/**
 * MCP API Endpoints
 *
 * Client for managing external MCP server connections.
 */

import { apiClient } from '../client';

export interface McpServer {
  id: string;
  userId: string;
  name: string;
  displayName: string;
  transport: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args: string[];
  env: Record<string, string>;
  url?: string;
  headers: Record<string, string>;
  enabled: boolean;
  autoConnect: boolean;
  status: 'connected' | 'disconnected' | 'error' | 'connecting';
  errorMessage?: string;
  toolCount: number;
  metadata: Record<string, unknown>;
  connected?: boolean; // live status enriched by API
  createdAt: string;
  updatedAt: string;
}

export interface McpServerTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface CreateMcpServerInput {
  name: string;
  displayName: string;
  transport: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  autoConnect?: boolean;
}

export interface UpdateMcpServerInput {
  displayName?: string;
  transport?: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  autoConnect?: boolean;
}

export interface McpServerInfo {
  server: {
    name: string;
    version: string;
    protocol: string;
    endpoint: string;
    transport: string;
  };
  tools: {
    count: number;
    items: Array<{
      name: string;
      qualifiedName: string;
      description: string;
      category?: string;
    }>;
  };
  configSnippets: Record<
    string,
    {
      label: string;
      description: string;
      config: Record<string, unknown>;
    }
  >;
}

type McpPresetEnvKind = 'secret' | 'plain';

export interface McpPresetEnvVar {
  name: string;
  kind: McpPresetEnvKind;
  label?: string;
  placeholder?: string;
  required?: boolean;
}

export interface McpPreset {
  id: string;
  displayName: string;
  description?: string;
  transport: 'stdio' | 'sse' | 'streamable-http';
  command?: string;
  args?: string[];
  url?: string;
  envVars?: McpPresetEnvVar[];
  docsUrl?: string;
  tags?: string[];
}

export interface InstallMcpPresetInput {
  env?: Record<string, string>;
  displayName?: string;
  enabled?: boolean;
  autoConnect?: boolean;
}

export const mcpApi = {
  /** Get OwnPilot MCP server info (endpoint URL, exposed tools, config snippets) */
  serverInfo: () => apiClient.get<McpServerInfo>('/mcp/serve/info'),

  /** List all configured MCP servers */
  list: () => apiClient.get<{ servers: McpServer[]; count: number }>('/mcp'),

  /** Add new MCP server configuration */
  create: (data: CreateMcpServerInput) => apiClient.post<McpServer>('/mcp', data),

  /** Get server details */
  get: (id: string) => apiClient.get<McpServer>(`/mcp/${id}`),

  /** Update server configuration */
  update: (id: string, data: UpdateMcpServerInput) => apiClient.put<McpServer>(`/mcp/${id}`, data),

  /** Delete server configuration */
  delete: (id: string) => apiClient.delete<{ deleted: boolean }>(`/mcp/${id}`),

  /** Connect to server */
  connect: (id: string) =>
    apiClient.post<{ connected: boolean; tools: McpServerTool[]; toolCount: number }>(
      `/mcp/${id}/connect`
    ),

  /** Disconnect from server */
  disconnect: (id: string) => apiClient.post<{ disconnected: boolean }>(`/mcp/${id}/disconnect`),

  /** List tools from a connected server */
  tools: (id: string) =>
    apiClient.get<{ tools: McpServerTool[]; count: number }>(`/mcp/${id}/tools`),

  /** Update per-tool settings (e.g. workflowUsable) */
  setToolSettings: (serverId: string, toolName: string, workflowUsable: boolean) =>
    apiClient.patch<{ toolName: string; workflowUsable: boolean }>(
      `/mcp/${serverId}/tool-settings`,
      { toolName, workflowUsable }
    ),

  /** Get the curated catalog of recommended external MCP servers */
  presets: () => apiClient.get<{ presets: McpPreset[]; count: number }>('/mcp/presets'),

  /** Install a preset as a new MCP server row (server-side resolves env + extraArgs) */
  installPreset: (id: string, data: InstallMcpPresetInput = {}) =>
    apiClient.post<{ server: McpServer; preset: { id: string; displayName: string } }>(
      `/mcp/presets/${id}/install`,
      data
    ),

  /** Start interactive OAuth (PKCE) for an outbound MCP server — returns browser URL */
  oauthStart: (id: string) =>
    apiClient.post<{
      authorizationUrl: string;
      state: string;
      redirectUri: string;
      discovery: Record<string, unknown>;
    }>(`/mcp/${id}/oauth/start`, {}),

  /** OAuth grant status (no secrets) */
  oauthStatus: (id: string) =>
    apiClient.get<{
      configured: boolean;
      expired?: boolean;
      hasRefreshToken?: boolean;
      scopes?: string[];
      expiresAt?: number | null;
    }>(`/mcp/${id}/oauth`),

  /** Clear stored OAuth tokens for a server */
  oauthRevoke: (id: string) => apiClient.delete<{ cleared: boolean }>(`/mcp/${id}/oauth`),
};
