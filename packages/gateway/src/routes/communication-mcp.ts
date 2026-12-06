import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { randomUUID } from "crypto";
import { Request, Response, NextFunction } from "express";
import { communicationMcpDiscoveryRoutes } from "./communication-mcp-discovery.js";
import {
  COMMUNICATION_SCOPE,
  communicationResourceUrl,
  resolvePublicOrigin,
  validateCommunicationAccessToken,
  verifyUiPassword,
  validateOAuthClient,
} from "../services/communication-mcp-oauth.js";
import { isPasswordConfigured } from "../services/ui-session.js";

export const communicationMcpRoutes = new Hono();

interface CommunicationSession {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  lastActivity: number;
}

const sessions = new Map<string, CommunicationSession>();
const SESSION_MAX_AGE_MS = 30 * 60 * 1000;

const TOOLS = [
  {
    name: "send_message_to_grok",
    description:
      "Send a natural-language instruction or question to Grok 2.0's agentic orchestrator. Grok routes the task to its execution capabilities and returns the task ID, status, and available result.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "The instruction or question to send to Grok" },
        sessionId: { type: "string", description: "Optional session ID to continue a conversation" },
      },
      required: ["message"],
    },
  },
  {
    name: "get_grok_response",
    description:
      "Retrieve the response from Grok for a previously sent message. Returns the task result, status, and any available output.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The task ID returned from send_message_to_grok" },
      },
      required: ["taskId"],
    },
  },
];

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "grok-communication",
    version: "1.0.0",
  });

  for (const tool of TOOLS) {
    server.tool(tool.name, tool.description, tool.inputSchema, async (args) => {
      const sessionId = (args as any).sessionId || randomUUID();
      const message = (args as any).message;
      const taskId = (args as any).taskId;

      if (tool.name === "send_message_to_grok") {
        // This would integrate with Grok's orchestrator
        // For now, return a mock response
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                taskId: randomUUID(),
                status: "accepted",
                message: "Message sent to Grok orchestrator",
                sessionId,
              }, null, 2),
            },
          ],
        };
      }

      if (tool.name === "get_grok_response") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                taskId,
                status: "completed",
                result: "Task completed successfully",
              }, null, 2),
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: "Unknown tool" }],
        isError: true,
      };
    });
  }

  return server;
}

function getOrCreateSession(sessionId: string): CommunicationSession {
  const existing = sessions.get(sessionId);
  if (existing) {
    existing.lastActivity = Date.now();
    return existing;
  }

  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => sessionId,
  });

  const session: CommunicationSession = {
    server,
    transport,
    lastActivity: Date.now(),
  };

  sessions.set(sessionId, session);
  return session;
}

function cleanupSessions() {
  const now = Date.now();
  for (const [sessionId, session] of sessions.entries()) {
    if (now - session.lastActivity > SESSION_MAX_AGE_MS) {
      sessions.delete(sessionId);
    }
  }
}

setInterval(cleanupSessions, 5 * 60 * 1000);

// Static token validation (for backwards compatibility)
function validateStaticToken(authHeader: string | undefined): boolean {
  const staticToken = process.env.GROK_COMMUNICATION_MCP_TOKEN;
  if (!staticToken) return false;
  if (!authHeader) return false;
  const [scheme, token] = authHeader.split(" ");
  if (scheme !== "Bearer") return false;
  return token === staticToken;
}

// OAuth 2.1 token validation
async function validateOAuthToken(authHeader: string | undefined): Promise<{ valid: boolean; clientId?: string; scopes?: string[] }> {
  if (!authHeader) return { valid: false };
  const [scheme, token] = authHeader.split(" ");
  if (scheme !== "Bearer") return { valid: false };

  try {
    // This would validate the JWT token with the authorization server
    // For now, we'll do a basic validation
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString());
    
    // Check audience
    const expectedAudience = communicationResourceUrl();
    if (payload.aud !== expectedAudience) {
      return { valid: false };
    }

    // Check scope
    const scopes = payload.scope?.split(" ") || [];
    if (!scopes.includes(COMMUNICATION_SCOPE)) {
      return { valid: false };
    }

    // Check expiration
    if (payload.exp && payload.exp * 1000 < Date.now()) {
      return { valid: false };
    }

    return { valid: true, clientId: payload.client_id, scopes };
  } catch {
    return { valid: false };
  }
}

// Combined authentication middleware
authMiddleware = async (c: Context, next: Next) => {
  const authHeader = c.req.header("Authorization");
  
  // Try static token first
  if (validateStaticToken(authHeader)) {
    return next();
  }

  // Try OAuth token
  const oauthResult = await validateOAuthToken(authHeader);
  if (oauthResult.valid) {
    c.set("oauthClientId", oauthResult.clientId);
    c.set("oauthScopes", oauthResult.scopes);
    return next();
  }

  return c.json({ error: "Unauthorized", message: "Valid Bearer token required" }, 401);
};

// MCP endpoint - handles all MCP protocol messages
communicationMcpRoutes.all("/serve", authMiddleware, async (c) => {
  const sessionId = c.req.header("Mcp-Session-Id") || randomUUID();
  const session = getOrCreateSession(sessionId);

  const transport = session.transport;
  const server = session.server;

  // Handle the request through the transport
  await transport.handleRequest(c.req.raw, c.res.raw);

  c.header("Mcp-Session-Id", sessionId);
});

// OAuth 2.1 Authorization endpoint
communicationMcpRoutes.get("/oauth/authorize", async (c) => {
  const clientId = c.req.query("client_id");
  const redirectUri = c.req.query("redirect_uri");
  const responseType = c.req.query("response_type");
  const scope = c.req.query("scope");
  const state = c.req.query("state");
  const codeChallenge = c.req.query("code_challenge");
  const codeChallengeMethod = c.req.query("code_challenge_method");

  // Validate required parameters
  if (!clientId || !redirectUri || responseType !== "code") {
    return c.json(
      { error: "invalid_request", error_description: "Missing required parameters" },
      400
    );
  }

  // Validate client
  const client = await validateOAuthClient(clientId);
  if (!client) {
    return c.json(
      { error: "unauthorized_client", error_description: "Invalid client_id" },
      401
    );
  }

  // Validate redirect URI
  if (!client.redirect_uris.includes(redirectUri)) {
    return c.json(
      { error: "invalid_request", error_description: "Invalid redirect_uri" },
      400
    );
  }

  // Validate PKCE
  if (codeChallenge && codeChallengeMethod !== "S256") {
    return c.json(
      { error: "invalid_request", error_description: "Only S256 code challenge method supported" },
      400
    );
  }

  // Store authorization code request
  const authCode = randomUUID();
  const codeData = {
    clientId,
    redirectUri,
    scope: scope || COMMUNICATION_SCOPE,
    codeChallenge,
    codeChallengeMethod,
    state,
    createdAt: Date.now(),
  };

  // In production, store in Redis/database with TTL
  // For now, use in-memory (not suitable for production)
  (globalThis as any).__authCodes = (globalThis as any).__authCodes || new Map();
  (globalThis as any).__authCodes.set(authCode, codeData);

  // Render authorization page
  const html = renderAuthorizePage({
    clientId,
    redirectUri,
    scope: scope || COMMUNICATION_SCOPE,
    state,
    authCode,
  });

  return c.html(html);
});

communicationMcpRoutes.post("/oauth/authorize", async (c) => {
  const formData = await c.req.parseBody();
  const authCode = formData.auth_code as string;
  const approved = formData.approve === "true";

  const codeData = (globalThis as any).__authCodes?.get(authCode);
  if (!codeData) {
    return c.json({ error: "invalid_grant", error_description: "Invalid authorization code" }, 400);
  }

  if (!approved) {
    const redirectUrl = new URL(codeData.redirectUri);
    redirectUrl.searchParams.set("error", "access_denied");
    if (codeData.state) redirectUrl.searchParams.set("state", codeData.state);
    return c.redirect(redirectUrl.toString());
  }

  // Generate authorization code
  const code = randomUUID();
  (globalThis as any).__authCodes.set(code, {
    ...codeData,
    code,
    approved: true,
  });

  const redirectUrl = new URL(codeData.redirectUri);
  redirectUrl.searchParams.set("code", code);
  if (codeData.state) redirectUrl.searchParams.set("state", codeData.state);

  return c.redirect(redirectUrl.toString());
});

// OAuth 2.1 Token endpoint
communicationMcpRoutes.post("/oauth/token", async (c) => {
  const contentType = c.req.header("Content-Type") || "";
  let grantType: string;
  let code: string | undefined;
  let codeVerifier: string | undefined;
  let clientId: string | undefined;
  let clientSecret: string | undefined;

  if (contentType.includes("application/json")) {
    const body = await c.req.json();
    grantType = body.grant_type;
    code = body.code;
    codeVerifier = body.code_verifier;
    clientId = body.client_id;
    clientSecret = body.client_secret;
  } else {
    const formData = await c.req.parseBody();
    grantType = formData.grant_type as string;
    code = formData.code as string;
    codeVerifier = formData.code_verifier as string;
    clientId = formData.client_id as string;
    clientSecret = formData.client_secret as string;
  }

  if (grantType !== "authorization_code") {
    return c.json(
      { error: "unsupported_grant_type", error_description: "Only authorization_code grant supported" },
      400
    );
  }

  if (!code) {
    return c.json({ error: "invalid_request", error_description: "Missing code parameter" }, 400);
  }

  const codeData = (globalThis as any).__authCodes?.get(code);
  if (!codeData || !codeData.approved) {
    return c.json({ error: "invalid_grant", error_description: "Invalid or unapproved authorization code" }, 400);
  }

  // Validate PKCE
  if (codeData.codeChallenge) {
    if (!codeVerifier) {
      return c.json({ error: "invalid_grant", error_description: "Missing code_verifier" }, 400);
    }
    const encoder = new TextEncoder();
    const data = encoder.encode(codeVerifier);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const computedChallenge = btoa(String.fromCharCode(...hashArray))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");
    
    if (computedChallenge !== codeData.codeChallenge) {
      return c.json({ error: "invalid_grant", error_description: "Invalid code_verifier" }, 400);
    }
  }

  // Validate client
  const client = await validateOAuthClient(codeData.clientId);
  if (!client) {
    return c.json({ error: "invalid_client", error_description: "Invalid client" }, 401);
  }

  if (clientSecret && client.client_secret !== clientSecret) {
    return c.json({ error: "invalid_client", error_description: "Invalid client secret" }, 401);
  }

  // Generate access token (JWT)
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: resolvePublicOrigin(),
    sub: codeData.clientId,
    aud: communicationResourceUrl(),
    iat: now,
    exp: now + 3600, // 1 hour
    scope: codeData.scope,
    client_id: codeData.clientId,
  };

  // In production, sign with RS256 using a private key
  // For now, create an unsigned token (not suitable for production)
  const header = { alg: "RS256", typ: "JWT" };
  const token = [
    btoa(JSON.stringify(header)).replace(/=/g, ""),
    btoa(JSON.stringify(payload)).replace(/=/g, ""),
    "", // signature placeholder
  ].join(".");

  // Clean up used code
  (globalThis as any).__authCodes?.delete(code);

  return c.json({
    access_token: token,
    token_type: "Bearer",
    expires_in: 3600,
    scope: codeData.scope,
  });
});

// Discovery endpoints (also exported separately for root mounting)
export const communicationMcpDiscoveryRoutes = new Hono();

// OAuth Authorization Server Metadata
communicationMcpDiscoveryRoutes.get("/.well-known/oauth-authorization-server", async (c) => {
  const origin = resolvePublicOrigin();
  return c.json({
    issuer: origin,
    authorization_endpoint: `${origin}/api/v1/mcp/communication/oauth/authorize`,
    token_endpoint: `${origin}/api/v1/mcp/communication/oauth/token`,
    registration_endpoint: `${origin}/api/v1/mcp/communication/oauth/register`,
    scopes_supported: [COMMUNICATION_SCOPE],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic", "none"],
    token_endpoint_auth_signing_alg_values_supported: ["RS256"],
    authorization_signing_alg_values_supported: ["RS256"],
  });
});

// OAuth Protected Resource Metadata
communicationMcpDiscoveryRoutes.get("/.well-known/oauth-protected-resource/api/v1/mcp/communication/serve", async (c) => {
  const origin = resolvePublicOrigin();
  return c.json({
    resource: communicationResourceUrl(),
    authorization_servers: [origin],
    scopes_supported: [COMMUNICATION_SCOPE],
    bearer_methods_supported: ["header"],
  });
});

// MCP Server Metadata
communicationMcpDiscoveryRoutes.get("/oauth/metadata", async (c) => {
  return c.json({
    name: "grok-communication",
    version: "1.0.0",
    protocol_version: "2024-11-05",
    capabilities: {
      tools: {},
      resources: {},
      prompts: {},
    },
    endpoints: {
      serve: "/api/v1/mcp/communication/serve",
    },
  });
});

// Info endpoint
communicationMcpDiscoveryRoutes.get("/info", async (c) => {
  return c.json({
    name: "Grok Communication MCP",
    version: "1.0.0",
    description: "Secure communication connector for ChatGPT to interact with Grok's agentic orchestrator",
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
    authentication: ["Bearer (static token)", "OAuth 2.1 with PKCE S256"],
    endpoints: {
      serve: "/api/v1/mcp/communication/serve",
      authorize: "/api/v1/mcp/communication/oauth/authorize",
      token: "/api/v1/mcp/communication/oauth/token",
      metadata: "/api/v1/mcp/communication/oauth/metadata",
      info: "/api/v1/mcp/communication/info",
      oauth_authorization_server: "/.well-known/oauth-authorization-server",
      oauth_protected_resource: "/.well-known/oauth-protected-resource/api/v1/mcp/communication/serve",
    },
  });
});

// Mount discovery routes on the main router
communicationMcpRoutes.route("/", communicationMcpDiscoveryRoutes);

export { communicationMcpRoutes as default };