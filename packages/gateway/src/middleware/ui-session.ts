/**
 * UI session middleware
 *
 * Validates the UI password session cookie / header and sets:
 * - sessionAuthenticated=true so API auth middleware is skipped
 * - userId='default' for the local single-user owner
 *
 * Notes:
 * 1. Auth-own paths (/auth/*) set sessionAuthenticated=true so API auth is skipped
 *    (login must be reachable without a session).
 * 2. MCP serve paths allow X-OwnPilot-Session as an alternate session carrier.
 */

import { createMiddleware } from 'hono/factory';
import { getCookie } from 'hono/cookie';
import { validateSession } from '../services/ui-auth.js';
import { apiError, ERROR_CODES } from '../routes/helpers.js';

const SESSION_COOKIE = 'ownpilot_session';

function shouldEnforceCsrf(method: string, source: 'cookie' | 'header'): boolean {
  if (source !== 'cookie') return false;
  return !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

function isTrustedBrowserOrigin(c: {
  req: { header: (name: string) => string | undefined; url: string };
}): boolean {
  const origin = c.req.header('Origin');
  const host = c.req.header('Host');
  if (!origin || !host) return false;
  try {
    const originHost = new URL(origin).host;
    return originHost === host;
  } catch {
    return false;
  }
}

function readSessionAuth(c: {
  req: { header: (name: string) => string | undefined };
}): { token: string | undefined; source: 'cookie' | 'header' } {
  const cookieToken = getCookie(c as never, SESSION_COOKIE);
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  const headerToken = c.req.header('X-OwnPilot-Session');
  if (headerToken) return { token: headerToken, source: 'header' };
  return { token: undefined, source: 'cookie' };
}

export function createUiSessionMiddleware() {
  return createMiddleware(async (c, next) => {
    const fullPath = c.req.path;
    // Strip ANY versioned API prefix (/api/v1, /api/v2, …) so the /auth/ and
    // /mcp/serve special cases work for all API versions. Previously a
    // hardcoded /api/v1 left the v2 mirror with the un-stripped prefix, so those
    // routes incorrectly required a session.
    const relativePath = fullPath.replace(/^\/api\/v\d+/, '');
    const allowMcpSessionHeader = relativePath.startsWith('/mcp/serve');
    const sessionAuth = readSessionAuth(c);

    // Login / logout / status must be reachable without a session
    if (relativePath.startsWith('/auth/')) {
      // If a valid session is already present, mark authenticated so handlers can use it
      if (sessionAuth.token && (await validateSession(sessionAuth.token))) {
        c.set('sessionAuthenticated', true);
        c.set('userId', 'default');
      } else {
        // Still skip API-key auth for /auth/* so login works
        c.set('sessionAuthenticated', true);
      }
      return next();
    }

    // Communication MCP handles its own auth (OAuth 2.1 + optional static Bearer).
    // Must not be blocked by the UI-password gate or ChatGPT discovery/authorize fails.
    // Browser OAuth callback for outbound MCP client (no session cookie yet)
    if (relativePath === '/mcp/oauth/callback') {
      c.set('sessionAuthenticated', true);
      await next();
      return;
    }

    if (relativePath === '/mcp/communication' || relativePath.startsWith('/mcp/communication/')) {
      return next();
    }

    // OAuth discovery metadata is public by design and must be reachable before authorization.
    if (
      relativePath === '/.well-known/oauth-authorization-server' ||
      relativePath === '/.well-known/oauth-protected-resource' ||
      relativePath === '/.well-known/oauth-protected-resource/api/v1/mcp/communication/serve'
    ) {
      return next();
    }

    const token = sessionAuth.token;
    if (token && (await validateSession(token))) {
      if (shouldEnforceCsrf(c.req.method, sessionAuth.source) && !isTrustedBrowserOrigin(c)) {
        return apiError(
          c,
          { code: ERROR_CODES.ACCESS_DENIED, message: 'CSRF validation failed' },
          403
        );
      }
      c.set('sessionAuthenticated', true);
      c.set('userId', 'default');
      return next();
    }

    // No valid UI session — leave sessionAuthenticated unset so API auth runs
    return next();
  });
}
