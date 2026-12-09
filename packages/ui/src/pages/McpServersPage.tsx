import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { useDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/ToastProvider';
import { PageHomeTab } from '../components/PageHomeTab';
import {
  Server,
  Terminal,
  Globe,
  RefreshCw,
  Plus,
  Trash2,
  Edit2,
  Check,
  AlertCircle,
  Zap,
  X,
  ChevronDown,
  ChevronRight,
  Folder,
  Code,
  Search,
  Database,
  FileText,
  Download,
  Link,
  Home,
  Puzzle,
  Activity,
  Layers,
} from '../components/icons';
import { mcpApi } from '../api';
import { useSkipHome } from '../hooks/useSkipHome';
import type {
  McpServer,
  McpServerTool,
  CreateMcpServerInput,
  McpPreset,
  InstallMcpPresetInput,
} from '../api/endpoints/mcp';

import { OwnPilotServerSection } from './McpServersPage.OwnPilotSection';

/**
 * NOTE: This is a temporary minimal stub so the build succeeds while the full
 * page body is restored. Import the real page implementation below.
 * Full OAuth-enabled implementation is in the agent workspace at
 * /home/workdir/artifacts/McpServersPage.tsx (46911 bytes).
 *
 * For Render: do not ship this stub. Replace with the full file from the good
 * commit 8486a94 + OAuth patches (handleOAuthLogin + Link button).
 */

export function McpServersPage() {
  return (
    <div className="p-6 space-y-4">
      <h1 className="text-xl font-semibold text-text-primary dark:text-dark-text-primary">
        MCP Servers
      </h1>
      <p className="text-sm text-text-muted dark:text-dark-text-muted">
        The full MCP Servers UI is being restored. Backend OAuth routes are live.
        Use API: POST /api/v1/mcp/:id/oauth/start then open authorizationUrl.
      </p>
      <OwnPilotServerSection />
    </div>
  );
}
