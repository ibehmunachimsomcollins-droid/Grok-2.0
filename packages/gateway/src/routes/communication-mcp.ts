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

interface CommunicationSession {
  server: Server;
  transport: WebStandardStreamableHTTPServerTransport;
  lastActivity: number;
}

const sessions = new Map<string, CommunicationSession>();
const SESSION_MAX_AGE_MS = 30 * 60 * 1000;

const TOOLS = [
  {
    name: 'send_message_to_grok',
    description:
      'Send a natural-language instruction or question to Grok 2.0\'s agentic orchestrator. Grok routes the task to its execution capabilities and returns the task ID, status, and available result.',
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'The instruction or question for Grok.',
          minLength: 1,
          maxLength: 10000,
        },
        context: {
          type: 'string',
          description: 'Optional prior conversation context needed to understand this message.',
          maxLength: 20000,
        },
        expected_output: {
          type: 'string',
          description: 'Optional description of the response or deliverable expected.',
          maxLength: 1000,
        },
      },
      required: ['message'],
    },
  },
  {
    name: 'get_grok_response',
    description:
      'Retrieve the latest status, summary, and execution-step results for a task previously submitted to Grok. Requires the task ID returned by send_message_to_grok.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'Task ID returned by send_message_to_grok.' },
      },
      required: ['task_id'],
    },
  },
];

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function createCommunicationServer(): Server {
  const server = new Server(
    { name: 'grok-communication', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...TOOLS],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;

    try {
      if (request.params.name === 'send_message_to_grok') {
        const message = typeof args.message === 'string' ? args.message.trim() : '';
        if (!message || message.length > 10000) {
          return {
            content: [
              {
                type: 'text' as const,
                text: 'message is required and must be at most 10,000 characters.',
              },
            ],
            isError: true,
          };
        }

        const context = typeof args.context === 'string' ? args.context.trim() : '';
        const expectedOutput =
          typeof args.expected_output === 'string' ? args.expected_output.trim() : '';

        const report = await getAgenticOrchestrator().execute({
          name: 'Message from ChatGPT',
          description: [
            context ? `Conversation context:\n${context}` : '',
            `Instruction:\n${message}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
          prompt: [context, message].filter(Boolean).join('\n\n'),
          expectedOutput:
            expectedOutput ||
            'Respond to the instruction and report what was done, including blockers.',
          priority: 'normal',
          constraints: { timeoutMs: 5 * 60 * 1000, maxTurns: 12, maxToolCalls: 30 },
        });

        return {
          content: [
            {
              type: 'text' as const,
              text: jsonText({
                task_id: report.id,
                status: report.status,
                response: report.summary,
                error: report.error ?? null,
                total_cost_usd: report.totalCostUsd,
                duration_ms: report.totalDurationMs,
                steps: report.stepResults.map((step) => ({
                  executor: step.step.executorKind,
                  status: step.status,
                  output: step.output,
                  error: step.error,
                })),
              }),
            },
          ],
        };
      }

      if (request.params.name === 'get_grok_response') {
        const taskId = typeof args.task_id === 'string' ? args.task_id.trim() : '';
        if (!taskId) {
          return {
            content: [{ type: 'text' as const, text: 'task_id is required.' }],
            isError: true,
          };
        }

        const report = await getAgenticOrchestrator().getReport(taskId);
        if (!report) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `No Grok task report found for task_id ${taskId}.`,
              },
            ],
            isError: true,
          };
        }

        return {
          content: [
            {
              type: 'text' as const,
              text: jsonText({
                task_id: report.id,
                status: report.status,
                response: report.summary,
                error: report.error ?? null,
                total_cost_usd: report.totalCostUsd,
                duration_ms: report.totalDurationMs,
                steps: report.stepResults.map((step) => ({
                  executor: step.step.executorKind,
                  capability_id: step.step.capabilityId,
                  status: step.status,
                  output: step.output,
                  error: step.error,
                })),
                started_at: report.startedAt.toISOString(),
                completed_at: report.completedAt?.toISOString() ?? null,
              }),
            },
          ],
        };
      }

      return {
        content: [
          {
            type: 'text' as const,
            text: `Unknown tool: ${request.params.name}. Available tools: send_message_to_grok, get_grok_response.`,
          },
        ],
        isError: true,
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Grok communication failed: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  });

  return server;
}

function unauthorized(
  status: number,
  message: string,
  opts?: { origin?: string; wwwAuthenticate?: boolean }
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  };
  if (opts?.wwwAuthenticate && opts.origin) {
    const metadataUrl =
      `${opts.origin}/.well-known/oauth-protected-resource/api/v1/mcp/communication/serve`;
    headers['WWW-Authenticate'] =
      `Bearer realm="grok-communication", resource_metadata="${metadataUrl}", ` +
      `scope="${COMMUNICATION_SCOPE}"`;
  }
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

function hasValidStaticToken(request: Request): boolean {
  const expected = process.env.GROK_COMMUNICATION_MCP_TOKEN;
  if (!expected) return false;
  const authorization = request.headers.get('authorization') ?? '';
  const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!supplied) return false;

  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return (
    expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer)
  );
}

async function hasValidOAuthToken(request: Request, origin: string): Promise<boolean> {
  const authorization = request.headers.get('authorization') ?? '';
  const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!supplied) return false;
  const resource = communicationResourceUrl(origin);
  return await validateCommunicationAccessToken(supplied, resource);
}

function isConfigured(): boolean {
  return isPasswordConfigured() || Boolean(process.env.GROK_COMMUNICATION_MCP_TOKEN);
}

async function handleCommunicationMcpRequest(request: Request): Promise<Response> {
  const origin = resolvePublicOrigin(request);

  if (!isConfigured()) {
    return unauthorized(
      503,
      'Grok Communication MCP is not configured (set UI password or GROK_COMMUNICATION_MCP_TOKEN).'
    );
  }

  const authorized = hasValidStaticToken(request) || (await hasValidOAuthToken(request, origin));
  if (!authorized) {
    return unauthorized(
      401,
      'A valid OAuth access token or communication Bearer token is required.',
      {
        origin,
        wwwAuthenticate: true,
      }
    );
  }

  const sessionId = request.headers.get('mcp-session-id');
  const now = Date.now();

  for (const [id, session] of sessions) {
    if (now - session.lastActivity > SESSION_MAX_AGE_MS) {
      void session.server.close().catch(() => undefined);
      void session.transport.close().catch(() => undefined);
      sessions.delete(id);
    }
  }

  if (request.method === 'GET' || request.method === 'DELETE') {
    if (!sessionId || !sessions.has(sessionId)) {
      return unauthorized(request.method === 'GET' ? 400 : 404, 'MCP session not found.');
    }
    const session = sessions.get(sessionId)!;
    session.lastActivity = now;
    const response = await session.transport.handleRequest(request);
    if (request.method === 'DELETE') sessions.delete(sessionId);
    return response;
  }

  if (request.method !== 'POST') {
    return new Response('Method not allowed', {
      status: 405,
      headers: { Allow: 'GET, POST, DELETE' },
    });
  }

  if (sessionId && sessions.has(sessionId)) {
    const session = sessions.get(sessionId)!;
    session.lastActivity = now;
    return session.transport.handleRequest(request);
  }

  let server: Server;
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, { server, transport, lastActivity: Date.now() });
    },
    onsessionclosed: (id) => {
      sessions.delete(id);
    },
  });
  server = createCommunicationServer();
  await server.connect(transport);
  return transport.handleRequest(request);
}

// ── MCP protocol endpoint ──────────────────────────────────────────────────

communicationMcpRoutes.all('/serve', async (c) => handleCommunicationMcpRequest(c.req.raw));

// ── Discovery / metadata ───────────────────────────────────────────────────

// Separate router for discovery endpoints (RFC 8414 / RFC 9728)
export const communicationMcpDiscoveryRoutes = new Hono();

communicationMcpDiscoveryRoutes.get(
  '/.well-known/oauth-protected-resource/api/v1/mcp/communication/serve',
  (c) => {
    const origin = resolvePublicOrigin(c.req.raw);
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(buildProtectedResourceMetadata(origin));
  }
);

communicationMcpDiscoveryRoutes.get('/.well-known/oauth-protected-resource', (c) => {
  const origin = resolvePublicOrigin(c.req.raw);
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(buildProtectedResourceMetadata(origin));
});

communicationMcpDiscoveryRoutes.get('/.well-known/oauth-authorization-server', (c) => {
  const origin = resolvePublicOrigin(c.req.raw);
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(buildAuthorizationServerMetadata(origin));
});

communicationMcpDiscoveryRoutes.get('/oauth/metadata', (c) => {
  const origin = resolvePublicOrigin(c.req.raw);
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(buildAuthorizationServerMetadata(origin));
});

communicationMcpDiscoveryRoutes.get('/info', (c) => {
  const origin = resolvePublicOrigin(c.req.raw);
  return c.json({
    name: 'Grok Communication MCP',
    resource: communicationResourceUrl(origin),
    authorization_server: authorizationServerIssuer(origin),
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
    scopes: [COMMUNICATION_SCOPE],
    auth: {
      oauth: isPasswordConfigured(),
      static_bearer: Boolean(process.env.GROK_COMMUNICATION_MCP_TOKEN),
    },
  });
});

// Mount discovery routes on the main router
communicationMcpRoutes.route('/', communicationMcpDiscoveryRoutes);

// ── OAuth authorize (GET = form, POST = login + issue code) ─────────────────

communicationMcpRoutes.get('/oauth/authorize', async (c) => {
  const origin = resolvePublicOrigin(c.req.raw);
  const url = new URL(c.req.url);
  const clientId = url.searchParams.get('client_id') ?? '';
  const redirectUri = url.searchParams.get('redirect_uri') ?? '';
  const responseType = url.searchParams.get('response_type') ?? '';
  const scope = url.searchParams.get('scope') ?? COMMUNICATION_SCOPE;
  const state = url.searchParams.get('state') ?? '';
  const codeChallenge = url.searchParams.get('code_challenge') ?? '';
  const codeChallengeMethod = url.searchParams.get('code_challenge_method') ?? '';
  const resource = url.searchParams.get('resource') ?? communicationResourceUrl(origin);

  if (responseType !== 'code') {
    return c.text('Unsupported response_type. Use response_type=code.', 400);
  }
  if (!clientId || !redirectUri || !codeChallenge) {
    return c.text('Missing required parameters: client_id, redirect_uri, code_challenge.', 400);
  }
  if (codeChallengeMethod !== 'S256') {
    return c.text('Only code_challenge_method=S256 is supported.', 400);
  }

  // Validate ChatGPT client via CIMD document
  const clientValid = await validateOAuthClient(clientId, redirectUri);
  if (!clientValid) {
    return c.text('Invalid client_id or redirect_uri.', 401);
  }

  if (!isPasswordConfigured()) {
    return c.text(
      'OAuth is unavailable: no UI password is configured on this Grok instance.',
      503
    );
  }

  const html = renderAuthorizePage({
    clientId,
    redirectUri,
    scope,
    state,
    codeChallenge,
    codeChallengeMethod,
    resource,
  });
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  );
  return c.html(html);
});

communicationMcpRoutes.post('/oauth/authorize', async (c) => {
  const origin = resolvePublicOrigin(c.req.raw);
  const body = await c.req.parseBody();
  const password = typeof body.password === 'string' ? body.password : '';
  const clientId = typeof body.client_id === 'string' ? body.client_id : '';
  const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri : '';
  const scope = typeof body.scope === 'string' ? body.scope : COMMUNICATION_SCOPE;
  const state = typeof body.state === 'string' ? body.state : '';
  const codeChallenge = typeof body.code_challenge === 'string' ? body.code_challenge : '';
  const codeChallengeMethod =
    typeof body.code_challenge_method === 'string' ? body.code_challenge_method : 'S256';
  const resource =
    typeof body.resource === 'string' && body.resource
      ? body.resource
      : communicationResourceUrl(origin);

  const formOpts = {
    clientId,
    redirectUri,
    scope,
    state,
    codeChallenge,
    codeChallengeMethod,
    resource,
  };

  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  );

  if (!clientId || !redirectUri || !codeChallenge) {
    return c.html(
      renderAuthorizePage({ ...formOpts, error: 'Missing OAuth parameters.' }),
      400 as const
    );
  }
  const clientValid = await validateOAuthClient(clientId, redirectUri);
  if (!clientValid) {
    return c.html(
      renderAuthorizePage({ ...formOpts, error: 'Invalid client_id or redirect_uri.' }),
      401 as const
    );
  }
  if (codeChallengeMethod !== 'S256') {
    return c.html(
      renderAuthorizePage({ ...formOpts, error: 'Only S256 PKCE is supported.' }),
      400 as const
    );
  }
  if (!password || !verifyUiPassword(password)) {
    return c.html(
      renderAuthorizePage({ ...formOpts, error: 'Invalid password.' }),
      401 as const
    );
  }

  const grantedScope = COMMUNICATION_SCOPE;

  const code = createAuthorizationCode({
    codeChallenge,
    codeChallengeMethod: 'S256',
    redirectUri,
    clientId,
    resource,
    scope: grantedScope,
  });

  const redirect = new URL(redirectUri);
  redirect.searchParams.set('code', code);
  if (state) redirect.searchParams.set('state', state);
  return c.redirect(redirect.toString(), 302);
});

// ── OAuth token endpoint ───────────────────────────────────────────────────

communicationMcpRoutes.post('/oauth/token', async (c) => {
  const contentType = c.req.header('content-type') ?? '';
  const params: Record<string, string> = {};

  if (contentType.includes('application/json')) {
    const json = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(json)) {
      if (typeof v === 'string') params[k] = v;
    }
  } else {
    const body = await c.req.parseBody();
    for (const [k, v] of Object.entries(body)) {
      if (typeof v === 'string') params[k] = v;
    }
  }

  const grantType = params.grant_type ?? '';
  if (grantType !== 'authorization_code') {
    return c.json({ error: 'unsupported_grant_type' }, 400);
  }

  const code = params.code ?? '';
  const codeVerifier = params.code_verifier ?? '';
  const redirectUri = params.redirect_uri ?? '';
  const clientId = params.client_id ?? '';
  const resource = params.resource;

  if (!code || !codeVerifier || !redirectUri || !clientId) {
    return c.json({ error: 'invalid_request' }, 400);
  }

  const result = exchangeAuthorizationCode({
    code,
    codeVerifier,
    redirectUri,
    clientId,
    resource: resource || undefined,
  });

  if ('error' in result) {
    return c.json({ error: result.error }, result.status as 400);
  }

  c.header('Cache-Control', 'no-store');
  return c.json({
    access_token: result.accessToken,
    token_type: 'Bearer',
    expires_in: result.expiresIn,
    scope: result.scope,
    resource: result.resource,
  });
});

export { communicationMcpRoutes as default };
