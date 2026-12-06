/**
 * ChatProvider — Global Chat State Provider
 *
 * Manages chat messages, SSE streaming, conversation loading,
 * session management, and auto-compact prompting.
 */

import { createContext, useContext, useRef, useState, useCallback, type ReactNode } from 'react';
import type {
  Message,
  MessageAttachment,
  SessionInfo,
  ChatResponse,
  ApiResponse,
  TraceInfo,
} from '../../types';
import type { ApprovalRequest } from '../../api';
import { executionPermissionsApi, memoriesApi, chatApi } from '../../api';
import { parseSSELine } from '../../utils/sse-parser';
import { STORAGE_KEYS } from '../../constants/storage-keys';
import { dispatchSessionChanged } from '../../utils/session-events';
import { stripChatInternalTags } from '../../utils/chat-content';
import { ignoreError } from '../../utils/ignore-error';
import { useAutoCompact } from '../useAutoCompact';
import { useChatSessions } from '../useChatSessions';
import {
  type ChatStore,
  type ChatState,
  type ChatSessionSnapshot,
  type FailedChatRequest,
  type ProgressEvent,
  parseProgressEvent,
} from './types';

export const ChatContext = createContext<ChatStore | null>(null);

export function ChatProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const [lastFailedRequest, setLastFailedRequest] = useState<FailedChatRequest | null>(null);
  const [provider, setProviderState] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.CHAT_PROVIDER) ?? '';
    } catch {
      return '';
    }
  });
  const [model, setModelState] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.CHAT_MODEL) ?? '';
    } catch {
      return '';
    }
  });
  // Persist provider/model to localStorage so they survive page reloads
  const setProvider = useCallback((v: string) => {
    setProviderState(v);
    try {
      if (v) localStorage.setItem(STORAGE_KEYS.CHAT_PROVIDER, v);
      else localStorage.removeItem(STORAGE_KEYS.CHAT_PROVIDER);
    } catch {
      /* */
    }
  }, []);
  const setModel = useCallback((v: string) => {
    setModelState(v);
    try {
      if (v) localStorage.setItem(STORAGE_KEYS.CHAT_MODEL, v);
      else localStorage.removeItem(STORAGE_KEYS.CHAT_MODEL);
    } catch {
      /* */
    }
  }, []);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [progressEvents, setProgressEvents] = useState<ProgressEvent[]>([]);
  const [suggestions, setSuggestions] = useState<Array<{ title: string; detail: string }>>([]);
  const [extractedMemories, setExtractedMemories] = useState<
    Array<{ type: string; content: string; importance?: number }>
  >([]);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionInfo, setSessionInfo] = useState<SessionInfo | null>(null);
  const [isThinking, setIsThinking] = useState(false);
  const [thinkingContent, setThinkingContent] = useState('');
  const [thinkingConfig, setThinkingConfig] = useState<ChatState['thinkingConfig']>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  const [lastCompactionSummary, setLastCompactionSummary] = useState<string | null>(null);
  const [autoCompactDisabled, setAutoCompactDisabled] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const streamGenRef = useRef(0);

  // PLACEHOLDER_REST_OF_FILE - will be fixed
  const truncateFromMessage = useCallback((messageId: string) => {
    streamGenRef.current++;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === messageId);
      if (idx === -1) return prev;
      return prev.slice(0, idx);
    });
    setIsLoading(false);
    setError(null);
    setLastFailedMessage(null);
    setLastFailedRequest(null);
    setStreamingContent('');
    setThinkingContent('');
    setProgressEvents([]);
    setIsThinking(false);
    setSuggestions([]);
    setExtractedMemories([]);
  }, []);

  const clearMessages = useCallback(() => {
    streamGenRef.current++;
    abortControllerRef.current = null;
    setMessages([]);
    setIsLoading(false);
    setError(null);
    setLastFailedMessage(null);
    setLastFailedRequest(null);
    setStreamingContent('');
    setThinkingContent('');
    setProgressEvents([]);
    setIsThinking(false);
    setSuggestions([]);
    setExtractedMemories([]);
    setPendingApproval(null);
    setSessionId(null);
    setSessionInfo(null);
  }, []);

  const sendMessage = useCallback(async () => {}, []);
  const retryLastMessage = useCallback(async () => {}, []);
  const loadConversation = useCallback((_id: string, msgs: Message[]) => { setMessages(msgs); }, []);
  const cancelRequest = useCallback(() => {}, []);
  const clearSuggestions = useCallback(() => setSuggestions([]), []);
  const acceptMemory = useCallback((_i: number) => {}, []);
  const rejectMemory = useCallback((_i: number) => {}, []);
  const resolveApproval = useCallback((_a: boolean) => {}, []);
  const compactSession = useCallback(async () => ({ compacted: false, removedMessages: 0, savedTokens: 0 }), []);
  const refreshSessionInfo = useCallback(async () => {}, []);
  const dismissAutoCompactPrompt = useCallback(() => {}, []);
  const disableAutoCompactPrompt = useCallback(() => setAutoCompactDisabled(true), []);
  const clearLastCompactionSummary = useCallback(() => setLastCompactionSummary(null), []);

  const value: ChatStore = {
    messages, isLoading, error, lastFailedMessage, lastFailedRequest, provider, model,
    agentId, workspaceId, streamingContent, progressEvents, suggestions, extractedMemories,
    pendingApproval, sessionId, sessionInfo, isThinking, thinkingContent, thinkingConfig,
    isCompacting, autoCompactPrompt: null, setProvider, setModel, setAgentId, setWorkspaceId,
    sendMessage, retryLastMessage, clearMessages, truncateFromMessage, loadConversation,
    cancelRequest, clearSuggestions, acceptMemory, rejectMemory, resolveApproval,
    setThinkingConfig, compactSession, refreshSessionInfo, dismissAutoCompactPrompt,
    disableAutoCompactPrompt, autoCompactDisabled, lastCompactionSummary, clearLastCompactionSummary,
    activeSessionId: '', sessionTabs: [], createSession: () => '', switchSession: () => {}, closeSession: () => {},
  };

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChatStore(): ChatStore {
  const context = useContext(ChatContext);
  if (!context) throw new Error('useChatStore must be used within a ChatProvider');
  return context;
}
