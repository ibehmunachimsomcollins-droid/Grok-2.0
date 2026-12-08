/**
 * Unit tests for outbound MCP OAuth (PKCE + discovery helpers).
 * Network discovery and DB persistence are mocked / exercised lightly.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  _clearPendingMcpOAuthFlowsForTest,
  _getPendingMcpOAuthFlowForTest,
  startMcpOAuthFlow,
  completeMcpOAuthFlow,
  discoverMcpOAuth,
} from "./oauth.js";

vi.mock("../../db/repositories/mcp-servers.js", () => ({
  getMcpServersRepo: () => ({
    getById: vi.fn(async (id: string) => {
      if (id === "missing") return null;
      return {
        id,
        userId: "default",
        name: "test-mcp",
        displayName: "Test MCP",
        transport: "streamable-http",
        args: [],
        env: {},
        url: "https://mcp.example.com/mcp",
        headers: {},
        enabled: true,
        autoConnect: true,
        status: "disconnected",
        toolCount: 0,
        metadata: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }),
    update: vi.fn(async () => null),
  }),
}));

vi.mock("../../db/data-encryption.js", () => ({
  serializeEncryptedJson: (data: Record<string, unknown>) => JSON.stringify(data),
  deserializeEncryptedJson: (parsed: unknown) =>
    typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {},
}));

beforeEach(() => {
  _clearPendingMcpOAuthFlowsForTest();
  vi.restoreAllMocks();
});

describe("discoverMcpOAuth", () => {
  it("falls back to heuristic endpoints when metadata is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: async () => ({}),
      })),
    );

    const d = await discoverMcpOAuth("https://mcp.example.com/v1/mcp");
    expect(d.authorizationEndpoint).toBe("https://mcp.example.com/authorize");
    expect(d.tokenEndpoint).toBe("https://mcp.example.com/token");
    expect(d.issuer).toBe("https://mcp.example.com");
  });

  it("uses authorization server metadata when available", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("oauth-protected-resource")) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            json: async () => ({
              resource: "https://mcp.example.com/v1/mcp",
              authorization_servers: ["https://auth.example.com"],
              scopes_supported: ["mcp:tools"],
            }),
          };
        }
        if (String(url).includes("oauth-authorization-server")) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            json: async () => ({
              issuer: "https://auth.example.com",
              authorization_endpoint: "https://auth.example.com/oauth/authorize",
              token_endpoint: "https://auth.example.com/oauth/token",
              code_challenge_methods_supported: ["S256"],
            }),
          };
        }
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({}),
        };
      }),
    );

    const d = await discoverMcpOAuth("https://mcp.example.com/v1/mcp");
    expect(d.authorizationEndpoint).toBe(
      "https://auth.example.com/oauth/authorize",
    );
    expect(d.tokenEndpoint).toBe("https://auth.example.com/oauth/token");
    expect(d.scopesSupported).toEqual(["mcp:tools"]);
    expect(d.codeChallengeMethodsSupported).toContain("S256");
  });
});

describe("startMcpOAuthFlow + completeMcpOAuthFlow", () => {
  it("creates a PKCE pending flow with S256 challenge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: async () => ({}),
      })),
    );

    const result = await startMcpOAuthFlow({
      serverId: "srv-1",
      userId: "default",
      redirectUri: "https://app.example.com/api/v1/mcp/oauth/callback",
      clientId: "test-client",
    });

    expect(result.authorizationUrl).toContain("response_type=code");
    expect(result.authorizationUrl).toContain("code_challenge_method=S256");
    expect(result.authorizationUrl).toContain("client_id=test-client");
    expect(result.state).toBeTruthy();

    const pending = _getPendingMcpOAuthFlowForTest(result.state);
    expect(pending).toBeDefined();
    expect(pending!.codeVerifier.length).toBeGreaterThan(20);
    expect(pending!.clientId).toBe("test-client");
  });

  it("exchanges code for tokens and clears pending state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          return {
            ok: true,
            status: 200,
            headers: { get: () => "application/json" },
            json: async () => ({
              access_token: "access-abc",
              refresh_token: "refresh-xyz",
              token_type: "Bearer",
              expires_in: 3600,
              scope: "mcp:tools",
            }),
          };
        }
        return {
          ok: false,
          status: 404,
          headers: { get: () => null },
          json: async () => ({}),
        };
      }),
    );

    const started = await startMcpOAuthFlow({
      serverId: "srv-1",
      userId: "default",
      redirectUri: "https://app.example.com/api/v1/mcp/oauth/callback",
    });

    const completed = await completeMcpOAuthFlow({
      code: "auth-code",
      state: started.state,
    });

    expect(completed.serverId).toBe("srv-1");
    expect(completed.tokens.accessToken).toBe("access-abc");
    expect(completed.tokens.refreshToken).toBe("refresh-xyz");
    expect(_getPendingMcpOAuthFlowForTest(started.state)).toBeUndefined();
  });

  it("rejects invalid state", async () => {
    await expect(
      completeMcpOAuthFlow({ code: "x", state: "nope" }),
    ).rejects.toThrow(/Invalid or expired OAuth state/);
  });
});
