/**
 * Outbound MCP OAuth 2.0 / 2.1 client (authorization-code + PKCE S256)
 *
 * Enables Grok 2.0 to authenticate to external MCP servers that require OAuth,
 * alongside the existing API-token / custom-header path.
 *
 * Discovery:
 *   - RFC 9728 protected-resource metadata (from the MCP resource URL)
 *   - RFC 8414 authorization-server metadata (from the issuer)
 *
 * Flow:
 *   - Browser redirect with PKCE (S256)
 *   - Callback on Grok 2.0 exchanges the code for tokens
 *   - Tokens stored encrypted, scoped to (mcp_server_id, user_id)
 *
 * Token injection:
 *   - resolveAuthHeaders() returns Authorization: Bearer <access_token>
 *     when a valid OAuth grant exists, otherwise falls through to the
 *     server's configured headers (API token / custom headers).
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  serializeEncryptedJson,
  deserializeEncryptedJson,
} from '../../db/data-encryption.js';
import { getMcpServersRepo, type McpServerRecord } from '../../db/repositories/mcp-servers.js';
import { getLog } from '../log.js';

const log = getLog('McpOAuth');

// =============================================================================
// Types
// =============================================================================

export interface McpOAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  expiresAt?: number; // epoch ms
  scopes?: string[];
  /** Client id used for this grant (needed for refresh). */
  clientId?: string;
  /** Token endpoint (cached from discovery so refresh works offline). */
  tokenUrl?: string;
}

export interface McpOAuthDiscovery {
  resource?: string;
  authorizationServers?: string[];
  scopesSupported?: string[];
  bearerMethodsSupported?: string[];
  /** Issuer from AS metadata. */
  issuer?: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  registrationEndpoint?: string;
  codeChallengeMethodsSupported?: string[];
  grantTypesSupported?: string[];
  responseTypesSupported?: string[];
  scopesSupportedAs?: string[];
  rawProtectedResource?: Record<string, unknown>;
  rawAuthorizationServer?: Record<string, unknown>;
}

export interface McpOAuthStartResult {
  authorizationUrl: string;
  state: string;
  /** Present so the UI can show what was discovered. */
  discovery: McpOAuthDiscovery;
}

interface PendingPkceFlow {
  serverId: string;
  userId: string;
  codeVerifier: string;
  state: string;
  redirectUri: string;
  clientId: string;
  tokenUrl: string;
  authorizationUrl: string;
  scopes?: string[];
  createdAtMs: number;
  expiresAtMs: number;
}

/** In-memory PKCE state. Flows expire in 10 minutes. */
const pendingFlows = new Map<string, PendingPkceFlow>();

const PKCE_TTL_MS = 10 * 60 * 1000;
const SKEW_MS = 30_000; // refresh 30s before expiry

// =============================================================================
// PKCE helpers
// =============================================================================

function base64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function generateCodeVerifier(): string {
  return base64Url(randomBytes(32));
}

function generateCodeChallengeS256(verifier: string): string {
  return base64Url(createHash('sha256').update(verifier).digest());
}

function generateState(): string {
  return base64Url(randomBytes(24));
}

// =============================================================================
// Discovery (RFC 9728 + RFC 8414)
// =============================================================================

function originOf(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.host}`;
}

function resourceMetadataUrls(resourceUrl: string): string[] {
  // RFC 9728: well-known path derived from the resource URL path.
  // Also try the origin-rooted path as a common fallback.
  const u = new URL(resourceUrl);
  const path = u.pathname.replace(/\/$/, '') || '';
  const candidates: string[] = [];
  if (path && path !== '/') {
    candidates.push(`${u.origin}/.well-known/oauth-protected-resource${path}`);
  }
  candidates.push(`${u.origin}/.well-known/oauth-protected-resource`);
  return candidates;
}

function authorizationServerMetadataUrls(issuer: string): string[] {
  // RFC 8414: issuer with path inserts well-known before the path.
  const u = new URL(issuer.endsWith('/') ? issuer.slice(0, -1) : issuer);
  const path = u.pathname.replace(/\/$/, '') || '';
  const candidates: string[] = [];
  if (path && path !== '/') {
    candidates.push(`${u.origin}/.well-known/oauth-authorization-server${path}`);
  }
  candidates.push(`${u.origin}/.well-known/oauth-authorization-server`);
  // OIDC fallback used by some MCP hosts
  candidates.push(`${u.origin}/.well-known/openid-configuration`);
  if (path && path !== '/') {
    candidates.push(`${u.origin}/.well-known/openid-configuration${path}`);
  }
  return candidates;
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch (err) {
    log.debug(`Discovery fetch failed for ${url}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Discover OAuth endpoints for an MCP server resource URL.
 * Tries RFC 9728 protected-resource metadata, then AS metadata (RFC 8414).
 * Falls back to origin-based heuristics when metadata is absent.
 */
export async function discoverMcpOAuth(resourceUrl: string): Promise<McpOAuthDiscovery> {
  const discovery: McpOAuthDiscovery = {};

  // --- Protected resource (RFC 9728) ---
  let pr: Record<string, unknown> | null = null;
  for (const url of resourceMetadataUrls(resourceUrl)) {
    pr = await fetchJson(url);
    if (pr) {
      discovery.rawProtectedResource = pr;
      break;
    }
  }

  if (pr) {
    if (typeof pr.resource === 'string') discovery.resource = pr.resource;
    if (Array.isArray(pr.authorization_servers)) {
      discovery.authorizationServers = pr.authorization_servers.filter(
        (x): x is string => typeof x === 'string'
      );
    }
    if (Array.isArray(pr.scopes_supported)) {
      discovery.scopesSupported = pr.scopes_supported.filter((x): x is string => typeof x === 'string');
    }
    if (Array.isArray(pr.bearer_methods_supported)) {
      discovery.bearerMethodsSupported = pr.bearer_methods_supported.filter(
        (x): x is string => typeof x === 'string'
      );
    }
  }

  // Issuer candidates: from PR metadata, else resource origin
  const issuers: string[] =
    discovery.authorizationServers && discovery.authorizationServers.length > 0
      ? discovery.authorizationServers
      : [originOf(resourceUrl)];

  // --- Authorization server (RFC 8414 / OIDC) ---
  for (const issuer of issuers) {
    for (const metaUrl of authorizationServerMetadataUrls(issuer)) {
      const as = await fetchJson(metaUrl);
      if (!as) continue;
      discovery.rawAuthorizationServer = as;
      if (typeof as.issuer === 'string') discovery.issuer = as.issuer;
      if (typeof as.authorization_endpoint === 'string')
        discovery.authorizationEndpoint = as.authorization_endpoint;
      if (typeof as.token_endpoint === 'string') discovery.tokenEndpoint = as.token_endpoint;
      if (typeof as.registration_endpoint === 'string')
        discovery.registrationEndpoint = as.registration_endpoint;
      if (Array.isArray(as.code_challenge_methods_supported)) {
        discovery.codeChallengeMethodsSupported = as.code_challenge_methods_supported.filter(
          (x): x is string => typeof x === 'string'
        );
      }
      if (Array.isArray(as.grant_types_supported)) {
        discovery.grantTypesSupported = as.grant_types_supported.filter(
          (x): x is string => typeof x === 'string'
        );
      }
      if (Array.isArray(as.response_types_supported)) {
        discovery.responseTypesSupported = as.response_types_supported.filter(
          (x): x is string => typeof x === 'string'
        );
      }
      if (Array.isArray(as.scopes_supported)) {
        discovery.scopesSupportedAs = as.scopes_supported.filter(
          (x): x is string => typeof x === 'string'
        );
      }
      if (discovery.authorizationEndpoint && discovery.tokenEndpoint) break;
    }
    if (discovery.authorizationEndpoint && discovery.tokenEndpoint) break;
  }

  // Heuristic fallback when discovery is incomplete (common during early MCP OAuth rollouts)
  if (!discovery.authorizationEndpoint || !discovery.tokenEndpoint) {
    const base = originOf(resourceUrl);
    discovery.authorizationEndpoint =
      discovery.authorizationEndpoint ?? `${base}/authorize`;
    discovery.tokenEndpoint = discovery.tokenEndpoint ?? `${base}/token`;
    discovery.issuer = discovery.issuer ?? base;
    log.info(
      `MCP OAuth discovery incomplete for ${resourceUrl}; using heuristic endpoints at ${base}`
    );
  }

  return discovery;
}

// =============================================================================
// Token storage (encrypted in mcp_servers.metadata.oauth)
// =============================================================================

interface StoredOAuthBlob {
  /** Encrypted envelope string or plaintext object depending on encryption flag. */
  tokens: string;
}

function readTokenSetFromServer(server: McpServerRecord): McpOAuthTokenSet | null {
  const oauth = server.metadata?.oauth as StoredOAuthBlob | undefined;
  if (!oauth?.tokens) return null;
  try {
    const parsed =
      typeof oauth.tokens === 'string'
        ? (JSON.parse(oauth.tokens) as unknown)
        : oauth.tokens;
    const data = deserializeEncryptedJson(parsed);
    if (typeof data.accessToken !== 'string' || !data.accessToken) return null;
    return {
      accessToken: data.accessToken as string,
      refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : undefined,
      tokenType: typeof data.tokenType === 'string' ? data.tokenType : undefined,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
      scopes: Array.isArray(data.scopes)
        ? data.scopes.filter((s): s is string => typeof s === 'string')
        : undefined,
      clientId: typeof data.clientId === 'string' ? data.clientId : undefined,
      tokenUrl: typeof data.tokenUrl === 'string' ? data.tokenUrl : undefined,
    };
  } catch (err) {
    log.warn(
      `Failed to decrypt OAuth tokens for MCP server ${server.id}: ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}

async function writeTokenSet(
  serverId: string,
  tokens: McpOAuthTokenSet | null
): Promise<void> {
  const repo = getMcpServersRepo();
  const server = await repo.getById(serverId);
  if (!server) throw new Error(`MCP server ${serverId} not found`);

  const metadata = { ...(server.metadata ?? {}) };
  if (!tokens) {
    delete metadata.oauth;
  } else {
    const envelope = serializeEncryptedJson({
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
      ...(tokens.tokenType ? { tokenType: tokens.tokenType } : {}),
      ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
      ...(tokens.scopes ? { scopes: tokens.scopes } : {}),
      ...(tokens.clientId ? { clientId: tokens.clientId } : {}),
      ...(tokens.tokenUrl ? { tokenUrl: tokens.tokenUrl } : {}),
    });
    metadata.oauth = { tokens: envelope } satisfies StoredOAuthBlob;
  }

  await repo.update(serverId, { metadata });
}

export async function getMcpOAuthTokens(serverId: string): Promise<McpOAuthTokenSet | null> {
  try {
    const repo = getMcpServersRepo();
    if (typeof repo.getById !== 'function') return null;
    const server = await repo.getById(serverId);
    if (!server) return null;
    return readTokenSetFromServer(server);
  } catch (err) {
    log.debug(
      `getMcpOAuthTokens failed for ${serverId}: ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}

export async function clearMcpOAuthTokens(serverId: string): Promise<void> {
  await writeTokenSet(serverId, null);
  log.info(`Cleared OAuth tokens for MCP server ${serverId}`);
}

function isTokenExpired(tokens: McpOAuthTokenSet): boolean {
  if (tokens.expiresAt === undefined) return false;
  return Date.now() >= tokens.expiresAt - SKEW_MS;
}

// =============================================================================
// Start / complete authorization-code + PKCE flow
// =============================================================================

export interface StartMcpOAuthOptions {
  serverId: string;
  userId: string;
  /** Absolute callback URL registered with the AS, e.g. https://host/api/v1/mcp/oauth/callback */
  redirectUri: string;
  /** Optional override; otherwise uses discovery / "ownpilot-mcp" public client. */
  clientId?: string;
  scopes?: string[];
}

/**
 * Begin interactive OAuth for an MCP server. Returns the browser authorization URL.
 */
export async function startMcpOAuthFlow(opts: StartMcpOAuthOptions): Promise<McpOAuthStartResult> {
  const repo = getMcpServersRepo();
  const server = await repo.getById(opts.serverId);
  if (!server || server.userId !== opts.userId) {
    throw new Error('MCP server not found');
  }
  if (!server.url) {
    throw new Error('OAuth requires a network transport with a URL');
  }

  const discovery = await discoverMcpOAuth(server.url);
  if (!discovery.authorizationEndpoint || !discovery.tokenEndpoint) {
    throw new Error('Could not discover authorization or token endpoint');
  }

  // Prefer S256; refuse if AS explicitly advertises only plain (rare)
  const methods = discovery.codeChallengeMethodsSupported;
  if (methods && methods.length > 0 && !methods.includes('S256') && !methods.includes('s256')) {
    throw new Error(
      `Authorization server does not support PKCE S256 (supported: ${methods.join(', ')})`
    );
  }

  const clientId =
    opts.clientId?.trim() ||
    (typeof server.metadata?.oauthClientId === 'string'
      ? server.metadata.oauthClientId
      : 'ownpilot-mcp');

  const scopes =
    opts.scopes ??
    discovery.scopesSupported ??
    discovery.scopesSupportedAs ??
    undefined;

  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallengeS256(codeVerifier);
  const state = generateState();

  const authUrl = new URL(discovery.authorizationEndpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', opts.redirectUri);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  if (scopes && scopes.length > 0) {
    authUrl.searchParams.set('scope', scopes.join(' '));
  }
  // RFC 9728 resource indicator when available
  if (discovery.resource || server.url) {
    authUrl.searchParams.set('resource', discovery.resource ?? server.url);
  }

  const now = Date.now();
  pendingFlows.set(state, {
    serverId: opts.serverId,
    userId: opts.userId,
    codeVerifier,
    state,
    redirectUri: opts.redirectUri,
    clientId,
    tokenUrl: discovery.tokenEndpoint,
    authorizationUrl: authUrl.toString(),
    scopes,
    createdAtMs: now,
    expiresAtMs: now + PKCE_TTL_MS,
  });

  // Opportunistic cleanup of expired flows
  for (const [k, v] of pendingFlows) {
    if (v.expiresAtMs < now) pendingFlows.delete(k);
  }

  log.info(`Started MCP OAuth PKCE flow for server=${opts.serverId}`);
  return {
    authorizationUrl: authUrl.toString(),
    state,
    discovery,
  };
}

export interface CompleteMcpOAuthOptions {
  code: string;
  state: string;
}

/**
 * Complete the PKCE flow: exchange code for tokens and persist encrypted.
 */
export async function completeMcpOAuthFlow(
  opts: CompleteMcpOAuthOptions
): Promise<{ serverId: string; tokens: McpOAuthTokenSet }> {
  const pending = pendingFlows.get(opts.state);
  if (!pending) {
    throw new Error('Invalid or expired OAuth state');
  }
  if (Date.now() > pending.expiresAtMs) {
    pendingFlows.delete(opts.state);
    throw new Error('OAuth flow expired; start again');
  }
  pendingFlows.delete(opts.state);

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: opts.code,
    redirect_uri: pending.redirectUri,
    client_id: pending.clientId,
    code_verifier: pending.codeVerifier,
  });

  const res = await fetch(pending.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });

  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const desc =
      typeof json.error_description === 'string'
        ? json.error_description
        : typeof json.error === 'string'
          ? json.error
          : `HTTP ${res.status}`;
    throw new Error(`Token exchange failed: ${desc}`);
  }

  if (typeof json.access_token !== 'string' || !json.access_token) {
    throw new Error('Token response missing access_token');
  }

  const tokens: McpOAuthTokenSet = {
    accessToken: json.access_token,
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : undefined,
    tokenType: typeof json.token_type === 'string' ? json.token_type : 'Bearer',
    expiresAt:
      typeof json.expires_in === 'number'
        ? Date.now() + json.expires_in * 1000
        : undefined,
    scopes:
      typeof json.scope === 'string'
        ? json.scope.split(/\s+/).filter(Boolean)
        : pending.scopes,
    clientId: pending.clientId,
    tokenUrl: pending.tokenUrl,
  };

  await writeTokenSet(pending.serverId, tokens);
  log.info(`MCP OAuth tokens stored for server=${pending.serverId}`);
  return { serverId: pending.serverId, tokens };
}

// =============================================================================
// Refresh
// =============================================================================

async function refreshTokens(tokens: McpOAuthTokenSet): Promise<McpOAuthTokenSet> {
  if (!tokens.refreshToken || !tokens.tokenUrl || !tokens.clientId) {
    throw new Error('Cannot refresh: missing refresh_token, tokenUrl, or clientId');
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tokens.refreshToken,
    client_id: tokens.clientId,
  });

  const res = await fetch(tokens.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });

  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const desc =
      typeof json.error_description === 'string'
        ? json.error_description
        : typeof json.error === 'string'
          ? json.error
          : `HTTP ${res.status}`;
    throw new Error(`Refresh failed: ${desc}`);
  }

  if (typeof json.access_token !== 'string' || !json.access_token) {
    throw new Error('Refresh response missing access_token');
  }

  return {
    accessToken: json.access_token,
    refreshToken:
      typeof json.refresh_token === 'string' ? json.refresh_token : tokens.refreshToken,
    tokenType: typeof json.token_type === 'string' ? json.token_type : tokens.tokenType,
    expiresAt:
      typeof json.expires_in === 'number'
        ? Date.now() + json.expires_in * 1000
        : tokens.expiresAt,
    scopes:
      typeof json.scope === 'string'
        ? json.scope.split(/\s+/).filter(Boolean)
        : tokens.scopes,
    clientId: tokens.clientId,
    tokenUrl: tokens.tokenUrl,
  };
}

/**
 * Return a valid access token for the MCP server, refreshing if needed.
 * Returns null when no OAuth grant is stored.
 */
export async function resolveMcpAccessToken(serverId: string): Promise<string | null> {
  const tokens = await getMcpOAuthTokens(serverId);
  if (!tokens) return null;

  if (!isTokenExpired(tokens)) {
    return tokens.accessToken;
  }

  if (!tokens.refreshToken) {
    log.warn(`OAuth access token expired for MCP server ${serverId} and no refresh_token`);
    return null;
  }

  try {
    const next = await refreshTokens(tokens);
    await writeTokenSet(serverId, next);
    log.info(`Refreshed OAuth token for MCP server ${serverId}`);
    return next.accessToken;
  } catch (err) {
    log.warn(
      `OAuth refresh failed for MCP server ${serverId}: ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }
}

/**
 * Build request headers for connecting to an MCP server.
 * Prefers a live OAuth access token; otherwise uses the server's configured
 * headers (API token / custom headers). Existing Authorization header is kept
 * when OAuth is not configured.
 *
 * Never throws — connection must still work with header-only auth when the
 * OAuth store is incomplete or mocked in tests.
 */
export async function resolveMcpAuthHeaders(
  server: McpServerRecord
): Promise<Record<string, string>> {
  const headers = { ...(server.headers ?? {}) };

  try {
    const accessToken = await resolveMcpAccessToken(server.id);
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
  } catch (err) {
    log.debug(
      `resolveMcpAuthHeaders OAuth lookup failed for ${server.id}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  return headers;
}

/** @internal — tests */
export function _clearPendingMcpOAuthFlowsForTest(): void {
  pendingFlows.clear();
}

/** @internal — tests */
export function _getPendingMcpOAuthFlowForTest(state: string): PendingPkceFlow | undefined {
  return pendingFlows.get(state);
}
