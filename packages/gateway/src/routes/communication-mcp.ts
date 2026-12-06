/**
 * Grok Communication MCP
 *
 * A deliberately narrow MCP surface for ChatGPT and other trusted clients.
 * It can submit a task to Grok's shared agentic orchestrator and retrieve its
 * report. It does not expose the general tool registry or administration APIs.
 */

import { timingSafeEqual, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { getAgenticOrchestrator } from './agentic.js';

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
      'Send a natural-language instruction or question to Grok 2.0’s agentic orchestrator. Grok routes the task to its execution capabilities and returns the task ID, status, and available result.',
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

function unauthorized(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function hasValidToken(request: Request): boolean {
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

async function handleCommunicationMcpRequest(request: Request): Promise<Response> {
  if (!process.env.GROK_COMMUNICATION_MCP_TOKEN) {
    return unauthorized(503, 'Grok Communication MCP is not configured.');
  }
  if (!hasValidToken(request)) {
    return unauthorized(401, 'A valid Bearer token is required.');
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

communicationMcpRoutes.all('/serve', async (c) => handleCommunicationMcpRequest(c.req.raw));
