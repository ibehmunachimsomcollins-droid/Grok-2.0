/**
 * Outbound MCP OAuth routes (authorization-code + PKCE)
 *
 * Mounted at /api/v1/mcp alongside the existing MCP management routes.
 * Does not modify inbound MCP server auth.
 */

import { Hono } from 'hono';
import { LOCAL_OWNER_ID, PUBLIC_BASE_URL } from '../config/defaults.js';
import { getMcpServersRepo } from '../db/repositories/mcp-servers.js';
import {
  startMcpOAuthFlow,
  completeMcpOAuthFlow,
  getMcpOAuthTokens,
  clearMcpOAuthTokens,
  discoverMcpOAuth,
} from '../services/mcp/oauth.js';
import { getLog } from '../services/log.js';
import { apiResponse, apiError, ERROR_CODES, getErrorMessage, sanitizeId } from './helpers.js';
import { wsGateway } from '../ws/server.js';

const log = getLog('McpOAuthRoutes');

export const mcpOAuthRoutes = new Hono();

function buildCallbackUrl(c: { req: { url: string; header: (n: string) => string | undefined } }): string {
  if (PUBLIC_BASE_URL) {
    return `${PUBLIC_BASE_URL.replace(/\/$/, '')}/api/v1/mcp/oauth/callback`;
  }
  const proto =
    c.req.header('x-forwarded-proto') ??
    (c.req.url.startsWith('https') ? 'https' : 'http');
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? 'localhost:8080';
  return `${proto}://${host}/api/v1/mcp/oauth/callback`;
}

/**
 * GET /:id/oauth/discover — Run RFC 9728 + RFC 8414 discovery for the server URL
 */
mcpOAuthRoutes.get('/:id/oauth/discover', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = sanitizeId(c.req.param('id'));
    const repo = getMcpServersRepo();
    const server = await repo.getById(id);
    if (!server || server.userId !== userId) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'MCP server not found' }, 404);
    }
    if (!server.url) {
      return apiError(
        c,
        { code: ERROR_CODES.VALIDATION_ERROR, message: 'Server has no URL (stdio cannot use OAuth)' },
        400
      );
    }
    const discovery = await discoverMcpOAuth(server.url);
    return apiResponse(c, { discovery });
  } catch (err) {
    log.error('MCP OAuth discovery failed:', err);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

/**
 * POST /:id/oauth/start — Begin interactive OAuth (returns browser authorization URL)
 * Body (optional): { clientId?, scopes? }
 */
mcpOAuthRoutes.post('/:id/oauth/start', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = sanitizeId(c.req.param('id'));
    const repo = getMcpServersRepo();
    const server = await repo.getById(id);
    if (!server || server.userId !== userId) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'MCP server not found' }, 404);
    }
    if (!server.url) {
      return apiError(
        c,
        { code: ERROR_CODES.VALIDATION_ERROR, message: 'Server has no URL (stdio cannot use OAuth)' },
        400
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      clientId?: unknown;
      scopes?: unknown;
    };

    const redirectUri = buildCallbackUrl(c);
    const result = await startMcpOAuthFlow({
      serverId: id,
      userId,
      redirectUri,
      clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
      scopes: Array.isArray(body.scopes)
        ? body.scopes.filter((s): s is string => typeof s === 'string')
        : undefined,
    });

    return apiResponse(c, {
      authorizationUrl: result.authorizationUrl,
      state: result.state,
      redirectUri,
      discovery: {
        issuer: result.discovery.issuer,
        authorizationEndpoint: result.discovery.authorizationEndpoint,
        tokenEndpoint: result.discovery.tokenEndpoint,
        scopesSupported: result.discovery.scopesSupported ?? result.discovery.scopesSupportedAs,
      },
    });
  } catch (err) {
    log.error('MCP OAuth start failed:', err);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

/**
 * GET /oauth/callback — Authorization server redirects here with ?code=&state=
 */
mcpOAuthRoutes.get('/oauth/callback', async (c) => {
  try {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const error = c.req.query('error');
    const errorDescription = c.req.query('error_description');

    if (error) {
      const msg = errorDescription || error;
      log.warn(`MCP OAuth callback error: ${msg}`);
      return c.html(
        `<!doctype html><html><body><h1>Authorization failed</h1><p>${escapeHtml(msg)}</p><p>You can close this window.</p></body></html>`,
        400
      );
    }

    if (!code || !state) {
      return c.html(
        '<!doctype html><html><body><h1>Missing code or state</h1><p>You can close this window.</p></body></html>',
        400
      );
    }

    const { serverId } = await completeMcpOAuthFlow({ code, state });
    wsGateway.broadcast('data:changed', {
      entity: 'mcp_server',
      action: 'updated',
      id: serverId,
    });

    return c.html(
      `<!doctype html><html><body>
        <h1>Connected</h1>
        <p>OAuth authorization completed for MCP server.</p>
        <p>You can close this window and return to Grok 2.0.</p>
        <script>try{window.close()}catch(e){}</script>
      </body></html>`
    );
  } catch (err) {
    log.error('MCP OAuth callback failed:', err);
    return c.html(
      `<!doctype html><html><body><h1>Token exchange failed</h1><p>${escapeHtml(getErrorMessage(err))}</p><p>You can close this window and try again.</p></body></html>`,
      500
    );
  }
});

/**
 * GET /:id/oauth — Status of stored OAuth grant (never returns tokens)
 */
mcpOAuthRoutes.get('/:id/oauth', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = sanitizeId(c.req.param('id'));
    const repo = getMcpServersRepo();
    const server = await repo.getById(id);
    if (!server || server.userId !== userId) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'MCP server not found' }, 404);
    }

    const tokens = await getMcpOAuthTokens(id);
    if (!tokens) {
      return apiResponse(c, { configured: false });
    }

    const expired =
      tokens.expiresAt !== undefined ? Date.now() >= tokens.expiresAt - 30_000 : false;

    return apiResponse(c, {
      configured: true,
      tokenType: tokens.tokenType ?? 'Bearer',
      expiresAt: tokens.expiresAt ?? null,
      expired,
      hasRefreshToken: Boolean(tokens.refreshToken),
      scopes: tokens.scopes ?? [],
    });
  } catch (err) {
    log.error('MCP OAuth status failed:', err);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

/**
 * DELETE /:id/oauth — Revoke / clear stored OAuth grant
 */
mcpOAuthRoutes.delete('/:id/oauth', async (c) => {
  try {
    const userId = LOCAL_OWNER_ID;
    const id = sanitizeId(c.req.param('id'));
    const repo = getMcpServersRepo();
    const server = await repo.getById(id);
    if (!server || server.userId !== userId) {
      return apiError(c, { code: ERROR_CODES.NOT_FOUND, message: 'MCP server not found' }, 404);
    }

    await clearMcpOAuthTokens(id);
    wsGateway.broadcast('data:changed', { entity: 'mcp_server', action: 'updated', id });
    return apiResponse(c, { cleared: true });
  } catch (err) {
    log.error('MCP OAuth clear failed:', err);
    return apiError(c, { code: ERROR_CODES.INTERNAL_ERROR, message: getErrorMessage(err) }, 500);
  }
});

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
