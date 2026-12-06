import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { Hono } from 'hono';

const COMMUNICATION_SCOPE = 'grok.communication';

const AUTH_CODE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;

interface AuthorizationCodeRecord {
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  redirectUri: string;
  clientId: string;
  resource: string;
  scope: string;
  createdAt: number;
}

interface AccessTokenRecord {
  clientId: string;
  resource: string;
  scope: string;
  createdAt: number;
}

const authCodes = new Map<string, AuthorizationCodeRecord>();
const accessTokens = new Map<string, AccessTokenRecord>();

function base64url(input: Buffer | string): string {
  const str = Buffer.isBuffer(input) ? input.toString('base64') : input;
  return str.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function base64urlDecode(input: string): Buffer {
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function generateToken(): string {
  return base64url(randomBytes(32));
}

function getEncryptionKey(): Buffer {
  const secret = process.env.GROK_OAUTH_ENCRYPTION_KEY;
  if (!secret) {
    throw new Error('GROK_OAUTH_ENCRYPTION_KEY is not set');
  }
  return createHash('sha256').update(secret).digest();
}

function encrypt(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return base64url(Buffer.concat([iv, ciphertext, authTag]));
}

function decrypt(ciphertext: string): string {
  const key = getEncryptionKey();
  const data = base64urlDecode(ciphertext);
  const iv = data.subarray(0, 12);
  const authTag = data.subarray(data.length - 16);
  const encrypted = data.subarray(12, data.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

function nowMs(): number {
  return Date.now();
}

function cleanupExpired() {
  const now = nowMs();
  for (const [code, record] of authCodes) {
    if (now - record.createdAt > AUTH_CODE_TTL_MS) {
      authCodes.delete(code);
    }
  }
  for (const [token, record] of accessTokens) {
    if (now - record.createdAt > ACCESS_TOKEN_TTL_MS) {
      accessTokens.delete(token);
    }
  }
}

setInterval(cleanupExpired, 60 * 1000);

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
      (doc.token_endpoint_auth_method === undefined || doc.token_endpoint_auth_method === 'none')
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
  };
}

export function buildAuthorizationServerMetadata(origin: string) {
  const issuer = authorizationServerIssuer(origin);
  return {
    issuer,
    authorization_endpoint: `${issuer}/api/v1/mcp/communication/oauth/authorize`,
    token_endpoint: `${issuer}/api/v1/mcp/communication/oauth/token`,
    registration_endpoint: `${issuer}/api/v1/mcp/communication/oauth/register`,
    scopes_supported: [COMMUNICATION_SCOPE],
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
  const code = generateToken();
  authCodes.set(code, {
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: params.codeChallengeMethod,
    redirectUri: params.redirectUri,
    clientId: params.clientId,
    resource: params.resource,
    scope: params.scope,
    createdAt: nowMs(),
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
  const record = authCodes.get(params.code);
  if (!record) {
    return { error: 'invalid_grant', status: 400 };
  }
  if (record.codeChallengeMethod !== 'S256') {
    return { error: 'invalid_grant', status: 400 };
  }
  const encoder = new TextEncoder();
  const data = encoder.encode(params.codeVerifier);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const computedChallenge = base64url(Buffer.from(hashArray));
  if (computedChallenge !== record.codeChallenge) {
    return { error: 'invalid_grant', status: 400 };
  }
  if (record.redirectUri !== params.redirectUri) {
    return { error: 'invalid_grant', status: 400 };
  }
  if (record.clientId !== params.clientId) {
    return { error: 'invalid_grant', status: 400 };
  }
  if (params.resource && record.resource !== params.resource) {
    return { error: 'invalid_grant', status: 400 };
  }
  authCodes.delete(params.code);

  const accessToken = generateToken();
  accessTokens.set(accessToken, {
    clientId: record.clientId,
    resource: record.resource,
    scope: record.scope,
    createdAt: nowMs(),
  });

  return {
    accessToken,
    expiresIn: ACCESS_TOKEN_TTL_MS / 1000,
    scope: record.scope,
    resource: record.resource,
  };
}

export async function validateCommunicationAccessToken(
  token: string,
  resource: string
): Promise<boolean> {
  const record = accessTokens.get(token);
  if (!record) return false;
  if (record.resource !== resource) return false;
  if (nowMs() - record.createdAt > ACCESS_TOKEN_TTL_MS) {
    accessTokens.delete(token);
    return false;
  }
  return true;
}

export function verifyUiPassword(password: string): boolean {
  const expected = process.env.GROK_UI_PASSWORD;
  if (!expected) return false;
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(password);
  return (
    expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer)
  );
}

export function renderAuthorizePage(opts: {
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
}): string {
  function escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const safeClientId = escapeHtml(opts.clientId);
  const safeRedirectUri = escapeHtml(opts.redirectUri);
  const safeScope = escapeHtml(opts.scope);
  const safeState = escapeHtml(opts.state);
  const safeCodeChallenge = escapeHtml(opts.codeChallenge);
  const safeCodeChallengeMethod = escapeHtml(opts.codeChallengeMethod);
  const safeResource = escapeHtml(opts.resource);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Grok Authorization</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 40px auto; padding: 24px; background: #fafafa; color: #1a1a1a; line-height: 1.6; }
    .card { background: white; border-radius: 12px; padding: 32px; box-shadow: 0 2px 8px rgba(0,0,0,0.08); }
    h1 { margin: 0 0 16px; font-size: 24px; font-weight: 600; }
    .details { margin: 16px 0; padding: 16px; background: #f5f5f5; border-radius: 8px; font-size: 14px; }
    .details div { margin: 8px 0; }
    .label { color: #666; font-weight: 500; }
    .value { font-family: monospace; word-break: break-all; }
    .btn-group { display: flex; gap: 12px; margin-top: 24px; }
    button { flex: 1; padding: 12px 24px; border: none; border-radius: 8px; font-size: 16px; font-weight: 600; cursor: pointer; transition: background 0.2s; }
    .btn-approve { background: #0066cc; color: white; }
    .btn-approve:hover { background: #0052a3; }
    .btn-deny { background: #e5e5e5; color: #333; }
    .btn-deny:hover { background: #d0d0d0; }
    input[type="hidden"] { display: none; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Grok Authorization Request</h1>
    <p>The application <strong>${safeClientId}</strong> is requesting access to your Grok account.</p>
    <div class="details">
      <div><span class="label">Scope:</span> <span class="value">${safeScope}</span></div>
      <div><span class="label">Redirect URI:</span> <span class="value">${safeRedirectUri}</span></div>
      <div><span class="label">Resource:</span> <span class="value">${safeResource}</span></div>
    </div>
    <form method="post" action="/api/v1/mcp/communication/oauth/authorize">
      <input type="hidden" name="client_id" value="${safeClientId}" />
      <input type="hidden" name="redirect_uri" value="${safeRedirectUri}" />
      <input type="hidden" name="scope" value="${safeScope}" />
      <input type="hidden" name="state" value="${safeState}" />
      <input type="hidden" name="code_challenge" value="${safeCodeChallenge}" />
      <input type="hidden" name="code_challenge_method" value="${safeCodeChallengeMethod}" />
      <input type="hidden" name="resource" value="${safeResource}" />
      <input type="hidden" name="password" value="" />
      <div class="btn-group">
        <button type="submit" name="approve" value="true" class="btn-approve">Allow</button>
        <button type="submit" name="approve" value="false" class="btn-deny">Deny</button>
      </div>
    </form>
  </div>
</body>
</html>`;
}

export { COMMUNICATION_SCOPE };
