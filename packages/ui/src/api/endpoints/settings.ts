/**
 * Settings API Endpoints
 *
 * SERVER-MANAGED CREDENTIALS: provider API keys are configured once in the
 * deployment environment (e.g. OPENROUTER_API_KEY on Render). No UI surface
 * saves or deletes provider keys — the gateway no longer exposes those
 * endpoints. The deprecated legacy methods below exist only so existing
 * pinned endpoint tests keep compiling; do not use them in UI code.
 */

import { apiClient } from '../client';
import type { SettingsData } from '../../types';

export interface ToolGroupInfo {
  id: string;
  name: string;
  description: string;
  toolCount: number;
  tools: string[];
  enabled: boolean;
  alwaysOn: boolean;
  defaultEnabled: boolean;
}

// ---- Model Routing Types ----

export interface ProcessRouting {
  provider: string | null;
  model: string | null;
  fallbackProvider: string | null;
  fallbackModel: string | null;
}

export interface ResolvedRouting extends ProcessRouting {
  source: 'process' | 'channel' | 'global' | 'first-configured';
}

export type RoutingProcess = 'chat' | 'channel' | 'channel_media' | 'pulse';

export type ChannelRoutingKind = 'default' | 'media';

export interface ModelRoutingData {
  routing: Record<RoutingProcess, ProcessRouting>;
  resolved: Record<RoutingProcess, ResolvedRouting>;
}

export interface ProcessRoutingData {
  routing: ProcessRouting;
  resolved: ResolvedRouting;
}

export interface ChannelRoutingEntry {
  pluginId: string;
  platform: string;
  name: string;
  status: string;
  routing: ProcessRouting;
  resolved: ResolvedRouting;
  mediaRouting: ProcessRouting;
  mediaResolved: ResolvedRouting;
}

// ---- Model Routing API ----

export const modelRoutingApi = {
  getAll: () => apiClient.get<ModelRoutingData>('/model-routing'),
  get: (process: RoutingProcess) => apiClient.get<ProcessRoutingData>(`/model-routing/${process}`),
  update: (process: RoutingProcess, data: Partial<ProcessRouting>) =>
    apiClient.put<ProcessRoutingData>(`/model-routing/${process}`, data),
  clear: (process: RoutingProcess) =>
    apiClient.delete<{ cleared: boolean }>(`/model-routing/${process}`),
  getChannels: () => apiClient.get<{ channels: ChannelRoutingEntry[] }>('/model-routing/channels'),
  getChannel: (pluginId: string, kind: ChannelRoutingKind = 'default') =>
    apiClient.get<ProcessRoutingData & { kind: ChannelRoutingKind }>(
      `/model-routing/channels/${pluginId}?kind=${kind}`
    ),
  updateChannel: (
    pluginId: string,
    data: Partial<ProcessRouting>,
    kind: ChannelRoutingKind = 'default'
  ) =>
    apiClient.put<ProcessRoutingData & { kind: ChannelRoutingKind }>(
      `/model-routing/channels/${pluginId}?kind=${kind}`,
      data
    ),
  clearChannel: (pluginId: string, kind: ChannelRoutingKind = 'default') =>
    apiClient.delete<{ cleared: boolean; kind: ChannelRoutingKind }>(
      `/model-routing/channels/${pluginId}?kind=${kind}`
    ),
};

// ---- Settings API ----

export const settingsApi = {
  get: () => apiClient.get<SettingsData>('/settings'),
  getProviders: () =>
    apiClient.get<{ providers: Array<{ id: string; name: string; apiKeyEnv: string }> }>(
      '/providers'
    ),
  setDefaultProvider: (provider: string) =>
    apiClient.post<void>('/settings/default-provider', { provider }),
  setDefaultModel: (model: string) => apiClient.post<void>('/settings/default-model', { model }),
  getToolGroups: () =>
    apiClient.get<{ groups: ToolGroupInfo[]; enabledGroupIds: string[] }>('/settings/tool-groups'),
  saveToolGroups: (enabledGroupIds: string[]) =>
    apiClient.put<{ enabledGroupIds: string[] }>('/settings/tool-groups', { enabledGroupIds }),
  getAllowedDirs: () => apiClient.get<{ dirs: string[] }>('/settings/coding-agents/allowed-dirs'),
  setAllowedDirs: (dirs: string[]) =>
    apiClient.put<{ dirs: string[] }>('/settings/coding-agents/allowed-dirs', { dirs }),

  // ---- Deprecated legacy key methods (server-managed credentials) ----
  // The gateway removed POST/DELETE /settings/api-keys. These shims are kept
  // solely for backwards compatibility with existing pinned endpoint tests.
  // They are NOT used by any UI surface and will 404 against the server.
  /** @deprecated Credentials are server-managed — do not use. */
  saveApiKey: (provider: string, apiKey: string) =>
    apiClient.post<void>('/settings/api-keys', { provider, apiKey }),
  /** @deprecated Credentials are server-managed — do not use. */
  deleteApiKey: (provider: string) => apiClient.delete<void>(`/settings/api-keys/${provider}`),
};
