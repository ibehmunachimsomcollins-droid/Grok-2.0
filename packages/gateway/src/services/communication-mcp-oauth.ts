/**
 * OAuth 2.1 support for the Grok Communication MCP connector.
 *
 * Implements the minimal surface required by the MCP authorization spec and
 * ChatGPT custom connectors:
 *   - Protected Resource Metadata (RFC 9728)
 *   - Authorization Server Metadata (RFC 8414)
 *   - Authorization Code + PKCE (S256)
 *   - Resource indicator (RFC 8707)
 *   - Opaque access tokens bound to the communication MCP audience
 *
 * User authentication reuses the existing UI password (verifyPassword) so the
 * operator never pastes the password into ChatGPT. Consent happens in a
 * browser page served by this gateway.
 *
 * Intentionally narrow: tokens issued here only grant access to the two
 * communication tools. They do not unlock the rest of the application.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PUBLIC_BASE_URL } from '../config/defaults.js';
import { getPasswordHash, isPasswordConfigured, verifyPassword } from './ui-session.js';
import { getLog } from './log.js';

const log = getLog('CommunicationMcpOAuth');

/** Scope granted by this AS — maps 1:1 to the two communication tools. */
export const COMMUNICATION_SCOPE = 'mcp:communication';

const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const ACCESS_TOKEN_TTL_SEC = 3600;

interface AuthCodeRecord {
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  redirectUri: string;
  clientId: string;
  resource: string;
  scope: string;
  expiresAt: number;
  used: boolean;
}

interface AccessTokenRecord {
  clientId: string;
  resource: string;
  scope: string;
  expiresAt: number;
}

const authCodes = new Map<string, AuthCodeRecord>();
const accessTokens = new Map<string, AccessTokenRecord>();

function cleanupExpired(): void {
  const now = Date.now();
  for (const [code, rec] of authCodes) {
    if (rec.expiresAt <= now || rec.used) authCodes.delete(code);
  }
  for (const [token, rec] of accessTokens) {
    if (rec.expiresAt <= now) accessTokens.delete(token);
  }
}

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('base64url');
}

/**
 * Resolve the canonical public origin for this gateway.
 * Prefer PUBLIC_BASE_URL; fall back to request headers when unset.
 */
export function resolvePublicOrigin(request: Request): string {
  if (PUBLIC_BASE_URL) {
    return PUBLIC_BASE_URL.replace(/\/$/, '');
  }
  const url = new URL(request.url);
  const proto =
    request.headers.get('x-forwarded-proto') ?? (url.protocol === 'https:' ? 'https' : 'http');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? url.host;
  return `${proto}://${host}`;
}

/** Canonical resource identifier for the communication MCP endpoint. */
export function communicationResourceUrl(origin: string): string {
  return `${origin.replace(/\/$/, '')}/api/v1/mcp/communication/serve`;
}

export function authorizationServerIssuer(origin: string): string {
  return origin.replace(/\/$/, '');
}

/** Validate ChatGPT's CIMD document and its exact registered callback URI. */
export async function validateOAuthClient(clientId: string, redirectUri: string): Promise<boolean> {
  try {
    const url = new URL(clientId);
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'chatgpt.com' ||
      !url.pathname ||
      url.username ||
      url.password
    ) {
      return false;
    }
    const response = await fetch(url.toString(), {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return false;
    const doc = (await response.json()) as {
      client_id?: unknown;
      redirect_uris?: unknown;
      token_endpoint_auth_method?: unknown;
    };
    return (
      doc.client_id === clientId &&
      Array.isArray(doc.redirect_uris) &&
      doc.redirect_uris.includes(redirectUri) &&
      (doc.token_endpoint_auth_method === undefined ||
        doc.token_endpoint_auth_method === 'none')
    );
  } catch {
    return false;
  }
}

export function buildProtectedResourceMetadata(origin: string) {
  const resource = communicationResourceUrl(origin);
  const issuer = authorizationServerIssuer(origin);
  return {
    resource,
    authorization_servers: [issuer],
    scopes_supported: [COMMUNICATION_SCOPE],
    bearer_methods_supported: ['header'],
    resource_documentation: `${origin}/api/v1/mcp/communication/info`,
  };
}

export function buildAuthorizationServerMetadata(origin: string) {
  const issuer = authorizationServerIssuer(origin);
  return {
    issuer,
    authorization_endpoint: `${issuer}/api/v1/mcp/communication/oauth/authorize`,
    token_endpoint: `${issuer}/api/v1/mcp/communication/oauth/token`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [COMMUNICATION_SCOPE],
    // ChatGPT uses its HTTPS-hosted CIMD; the authorization endpoint validates
    // the document and exact callback URI before issuing a code.
    client_id_metadata_document_supported: true,
  };
}

export function createAuthorizationCode(params: {
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  redirectUri: string;
  clientId: string;
  resource: string;
  scope: string;
}): string {
  cleanupExpired();
  const code = randomToken(24);
  authCodes.set(code, {
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: params.codeChallengeMethod,
    redirectUri: params.redirectUri,
    clientId: params.clientId,
    resource: params.resource,
    scope: params.scope,
    expiresAt: Date.now() + AUTH_CODE_TTL_MS,
    used: false,
  });
  return code;
}

export function exchangeAuthorizationCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  resource?: string;
}):
  | { accessToken: string; expiresIn: number; scope: string; resource: string }
  | { error: string; status: number } {
  cleanupExpired();
  const rec = authCodes.get(params.code);
  if (!rec || rec.used || rec.expiresAt <= Date.now()) {
    return { error: 'invalid_grant', status: 400 };
  }
  if (rec.clientId !== params.clientId) {
    return { error: 'invalid_grant', status: 400 };
  }
  if (rec.redirectUri !== params.redirectUri) {
    return { error: 'invalid_grant', status: 400 };
  }
  if (params.resource && params.resource !== rec.resource) {
    return { error: 'invalid_target', status: 400 };
  }

  // PKCE S256 verification
  const expectedChallenge = sha256Base64Url(params.codeVerifier);
  const a = Buffer.from(expectedChallenge);
  const b = Buffer.from(rec.codeChallenge);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { error: 'invalid_grant', status: 400 };
  }

  rec.used = true;
  authCodes.delete(params.code);

  const accessToken = randomToken(32);
  accessTokens.set(accessToken, {
    clientId: rec.clientId,
    resource: rec.resource,
    scope: rec.scope,
    expiresAt: Date.now() + ACCESS_TOKEN_TTL_MS,
  });

  log.info('Issued communication MCP access token', {
    clientId: rec.clientId,
    resource: rec.resource,
  });

  return {
    accessToken,
    expiresIn: ACCESS_TOKEN_TTL_SEC,
    scope: rec.scope,
    resource: rec.resource,
  };
}

/**
 * Validate a Bearer token for the communication MCP resource.
 * Returns true only when the token is a live access token issued by this AS
 * for the expected resource (or when resource check is skipped for the static
 * token path handled separately).
 */
export function validateCommunicationAccessToken(token: string, expectedResource: string): boolean {
  cleanupExpired();
  const rec = accessTokens.get(token);
  if (!rec) return false;
  if (rec.expiresAt <= Date.now()) {
    accessTokens.delete(token);
    return false;
  }
  // Audience / resource binding (RFC 8707)
  if (rec.resource !== expectedResource) {
    return false;
  }
  // Scope must include our communication scope
  const scopes = rec.scope.split(/\s+/);
  if (!scopes.includes(COMMUNICATION_SCOPE)) {
    return false;
  }
  return true;
}

export function verifyUiPassword(password: string): boolean {
  if (!isPasswordConfigured()) return false;
  const hash = getPasswordHash();
  if (!hash) return false;
  return verifyPassword(password, hash);
}

/**
 * Minimal HTML login + consent page.
 * Reuses the existing UI password so the user never pastes credentials into ChatGPT.
 */
export function renderAuthorizePage(opts: {
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
  error?: string;
}): string {
  const errorHtml = opts.error
    ? `<p style="color:#b91c1c;margin:0 0 1rem">${escapeHtml(opts.error)}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Grok Communication MCP</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b0f19; color: #e5e7eb; }
    .card { width: min(420px, 92vw); background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 1.5rem; box-shadow: 0 10px 40px rgba(0,0,0,.35); }
    h1 { font-size: 1.15rem; margin: 0 0 .5rem; }
    p { margin: 0 0 1rem; color: #9ca3af; font-size: .9rem; line-height: 1.4; }
    label { display: block; font-size: .85rem; margin-bottom: .35rem; color: #d1d5db; }
    input[type=password] { width: 100%; box-sizing: border-box; padding: .65rem .75rem; border-radius: 8px; border: 1px solid #374151; background: #0b1220; color: #f9fafb; margin-bottom: 1rem; }
    button { width: 100%; padding: .7rem 1rem; border: 0; border-radius: 8px; background: #2563eb; color: white; font-weight: 600; cursor: pointer; }
    button:hover { background: #1d4ed8; }
    .meta { font-size: .75rem; color: #6b7280; margin-top: 1rem; word-break: break-all; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize ChatGPT → Grok</h1>
    <p>Sign in with your Grok 2.0 password to allow ChatGPT to send tasks and read results through the communication connector. This does not grant access to the rest of the application.</p>
    ${errorHtml}
    <form method="POST" action="">
      <input type="hidden" name="client_id" value="${escapeHtml(opts.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(opts.redirectUri)}" />
      <input type="hidden" name="scope" value="${escapeHtml(opts.scope)}" />
      <input type="hidden" name="state" value="${escapeHtml(opts.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(opts.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(opts.codeChallengeMethod)}" />
      <input type="hidden" name="resource" value="${escapeHtml(opts.resource)}" />
      <label for="password">Grok password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" autofocus />
      <button type="submit">Authorize</button>
    </form>
    <p class="meta">Client: ${escapeHtml(opts.clientId)}<br/>Resource: ${escapeHtml(opts.resource)}</p>
  </div>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
