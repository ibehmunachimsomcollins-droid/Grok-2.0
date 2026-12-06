import { createServer } from "node:http";
import { timingSafeEqual, randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const PORT = Number(process.env.PORT || 10000);
const ORBIT_API_URL = (process.env.ORBIT_API_URL || "").replace(/\/$/, "");
const ORBIT_API_KEY = process.env.ORBIT_API_KEY || "";
const ORBIT_API_AUTH_HEADER = process.env.ORBIT_API_AUTH_HEADER || "Authorization";
const ORBIT_API_AUTH_PREFIX = process.env.ORBIT_API_AUTH_PREFIX ?? "Bearer ";
const MCP_ACCESS_TOKEN = process.env.MCP_ACCESS_TOKEN || "";

if (!ORBIT_API_URL || !MCP_ACCESS_TOKEN) {
  console.error("Missing required configuration: ORBIT_API_URL, MCP_ACCESS_TOKEN");
  process.exit(1);
}

const tools = [
  { name: "search_tools", description: "Search Orbit's available tools by natural-language query.", inputSchema: { type: "object", properties: { query: { type: "string", description: "What you want Orbit to do or the capability you need." } }, required: ["query"] } },
  { name: "get_tool_help", description: "Get usage instructions and parameter details for an Orbit tool.", inputSchema: { type: "object", properties: { tool_name: { type: "string", description: "Qualified or unqualified Orbit tool name." } }, required: ["tool_name"] } },
  { name: "use_tool", description: "Execute one Orbit tool. Use search_tools first when the correct tool name is unknown.", inputSchema: { type: "object", properties: { tool_name: { type: "string" }, arguments: { type: "object", additionalProperties: true } }, required: ["tool_name", "arguments"] } },
  { name: "batch_use_tool", description: "Execute a batch of Orbit tool calls.", inputSchema: { type: "object", properties: { calls: { type: "array", items: { type: "object", properties: { tool_name: { type: "string" }, arguments: { type: "object", additionalProperties: true } }, required: ["tool_name", "arguments"] } } }, required: ["calls"] } }
];

function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function authorized(req) {
  const header = req.headers.authorization || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  return supplied.length > 0 && safeEqual(supplied, MCP_ACCESS_TOKEN);
}
function createMcpServer() {
  const server = new Server({ name: "Orbit Private MCP Provider", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    if (!tools.some((tool) => tool.name === name)) {
      return { content: [{ type: "text", text: `Unknown provider tool: ${name}` }], isError: true };
    }
    if (!ORBIT_API_KEY) {
      return { content: [{ type: "text", text: "Orbit upstream authentication is not configured. Set ORBIT_API_KEY in the Render service environment." }], isError: true };
    }
    try {
      const response = await fetch(`${ORBIT_API_URL}/api/v1/mcp/tool-call`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [ORBIT_API_AUTH_HEADER]: `${ORBIT_API_AUTH_PREFIX}${ORBIT_API_KEY}`
        },
        body: JSON.stringify({ tool_name: name, arguments: args }),
        signal: AbortSignal.timeout(60_000)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) {
        const message = payload.error?.message || payload.message || `Orbit API returned HTTP ${response.status}`;
        return { content: [{ type: "text", text: message }], isError: true };
      }
      const data = payload.data ?? payload;
      const output = typeof data.content === "string" ? data.content : JSON.stringify(data.content ?? data, null, 2);
      return { content: [{ type: "text", text: output }], ...(data.isError ? { isError: true } : {}) };
    } catch (error) {
      return { content: [{ type: "text", text: `Orbit request failed: ${error.message}` }], isError: true };
    }
  });
  return server;
}

const sessions = new Map();
const httpServer = createServer(async (req, res) => {
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", provider: "orbit-mcp-provider" }));
    return;
  }
  if (!["/mcp", "/mcp/"].includes(new URL(req.url, "http://localhost").pathname)) {
    res.writeHead(404); res.end("Not found"); return;
  }
  if (!authorized(req)) {
    res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" });
    res.end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }
  const sid = req.headers["mcp-session-id"];
  if (req.method === "GET" || req.method === "DELETE") {
    const session = sid && sessions.get(sid);
    if (!session) { res.writeHead(404); res.end("Session not found"); return; }
    await session.transport.handleRequest(req, res);
    return;
  }
  if (req.method !== "POST") { res.writeHead(405); res.end("Method not allowed"); return; }
  if (sid && sessions.has(sid)) {
    await sessions.get(sid).transport.handleRequest(req, res);
    return;
  }
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => sessions.set(id, { server, transport }),
    onsessionclosed: (id) => sessions.delete(id)
  });
  transport.onclose = () => {
    for (const [id, session] of sessions) if (session.transport === transport) sessions.delete(id);
  };
  await server.connect(transport);
  await transport.handleRequest(req, res);
});

httpServer.listen(PORT, "0.0.0.0", () => console.log(`Orbit MCP provider listening on ${PORT}`));
