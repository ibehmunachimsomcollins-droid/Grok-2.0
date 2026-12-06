/**
 * Grok Communication MCP
 *
 * A deliberately narrow MCP surface for ChatGPT and other trusted clients.
 * It can submit a task to Grok's shared agentic orchestrator and retrieve its
 * report. It does not expose the general tool registry or administration APIs.
 *
 * Authentication:
 *   1. OAuth 2.1 (authorization code + PKCE S256) — preferred for ChatGPT
 *   2. Static Bearer token via GROK_COMMUNICATION_MCP_TOKEN — fallback / CLI
 *
 * OAuth tokens are audience-bound to this resource and scoped only to the two
 * communication tools.
 */

import { timingSafeEqual, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { getAgenticOrchestrator } from './agentic.js';
import {
  COMMUNICATION_SCOPE,
  authorizationServerIssuer,
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  communicationResourceUrl,
  createAuthorizationCode,
  exchangeAuthorizationCode,
  renderAuthorizePage,
  resolvePublicOrigin,
  validateCommunicationAccessToken,
  verifyUiPassword,
  validateOAuthClient,
} from '../services/communication-mcp-oauth.js';
import { isPasswordConfigured } from '../services/ui-session.js';

export const communicationMcpRoutes = new Hono();

/** Standard root-level OAuth discovery locations required by MCP clients. */
export const communicationMcpDiscoveryRoutes = new Hono();
communicationMcpDiscoveryRoutes.get('/.well-known/oauth-authorization-server', (c) => {
  const origin = resolvePublicOrigin(c.req.raw);
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(buildAuthorizationServerMetadata(origin));
});
communicationMcpDiscoveryRoutes.get(
  '/.well-known/oauth-protected-resource/api/v1/mcp/communication/serve',
  (c) => {
    const origin = resolvePublicOrigin(c.req.raw);
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(buildProtectedResourceMetadata(origin));
  }
);
