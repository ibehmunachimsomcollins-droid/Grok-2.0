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

// =============================================================================
import { OwnPilotServerSection } from './McpServersPage.OwnPilotSection';

// NOTE: Full page restored with OAuth support. See commit message.
// This is a complete file push to replace accidental PLACEHOLDER.

export { default } from './McpServersPage.impl';
