import { useRef, useEffect, useState, useCallback, lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router';
import { ChatInput, type ChatInputHandle } from '../components/ChatInput';
import { MessageList } from '../components/MessageList';
import { SuggestionChips } from '../components/SuggestionChips';
import { MemoryCards } from '../components/MemoryCards';
import { useChatStore } from '../hooks/useChatStore';
import { ChatStarterPrompts } from '../components/ChatStarterPrompts';
import { useGateway } from '../hooks/useWebSocket';
import { StreamingResponseArea } from '../components/StreamingResponseArea';
import { ChannelMessageList } from '../components/ChannelMessageList';
import type { Conversation, ChannelInfo } from '../api';

// Lazy-load rarely-used components
const ExecutionApprovalDialog = lazy(() =>
  import('../components/ExecutionApprovalDialog').then((m) => ({
    default: m.ExecutionApprovalDialog,
  }))
);
import { Bot, Telegram, WhatsApp, MessageSquare } from '../components/icons';
import { modelsApi, settingsApi, agentsApi, chatApi } from '../api';
import { ignoreError } from '../utils/ignore-error';
import type { AgentDetail } from '../types';

export function ChatPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    messages,
    isLoading,
    error,
    lastFailedMessage,
    provider,
    model,
    workspaceId,
    streamingContent,
    progressEvents,
    setProvider,
    setModel,
    setAgentId,
    suggestions,
    extractedMemories,
    pendingApproval,
    sessionId,
    sendMessage,
    retryLastMessage,
    loadConversation,
    cancelRequest,
    clearSuggestions,
    acceptMemory,
    rejectMemory,
    resolveApproval,
    isThinking,
    thinkingContent,
    createSession,
    switchSession,
  } = useChatStore();

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<ChatInputHandle>(null);
  const [currentAgent, setCurrentAgent] = useState<AgentDetail | null>(null);

  // Channel mode state
  const [activeConv, setActiveConv] = useState<Conversation | null>(null);
  const [channelMessages, setChannelMessages] = useState<
    Array<{
      id: string;
      role: 'user' | 'assistant';
      content: string;
      timestamp: string;
      direction: 'inbound' | 'outbound';
      senderName?: string;
    }>
  >([]);
  const [channelInfo, setChannelInfo] = useState<ChannelInfo | null>(null);
  const [isChannelMode, setIsChannelMode] = useState(false);
  const { subscribe } = useGateway();

  // Personal starters moved to ChatStarterPrompts

  // WS subscription for real-time channel message updates in channel mode
  useEffect(() => {
    if (!isChannelMode || !channelInfo) return;
    return subscribe<{
      id: string;
      channelId: string;
      sender: string;
      content: string;
      timestamp: string;
      direction: 'incoming' | 'outgoing';
    }>('channel:message', (data) => {
      if (data.channelId !== channelInfo.channelPluginId) return;
      const role = data.direction === 'incoming' ? 'user' : 'assistant';
      setChannelMessages((prev) => {
        // Deduplicate by content+role+approximate time (optimistic messages)
        const isOptimistic =
          role === 'user' &&
          prev.some(
            (m) => m.id.startsWith('optimistic:') && m.content === data.content && m.role === 'user'
          );
        if (isOptimistic) {
          // Replace the optimistic message with the real one
          return prev.map((m) =>
            m.id.startsWith('optimistic:') && m.content === data.content && m.role === 'user'
              ? { ...m, id: data.id }
              : m
          );
        }
        // Avoid adding duplicates
        if (prev.some((m) => m.id === data.id)) return prev;
        return [
          ...prev,
          {
            id: data.id,
            role,
            content: data.content,
            timestamp: data.timestamp,
            direction: data.direction === 'incoming' ? 'inbound' : 'outbound',
            senderName: data.sender,
          },
        ];
      });
    });
  }, [isChannelMode, channelInfo, subscribe]);

  // The model is selected by server configuration; the client never exposes a picker.
  useEffect(() => {
    if (!provider) fetchData();
  }, []);

  const fetchData = async () => {
    try {
      // Fetch models, providers, and settings in parallel
      const [modelsData, settingsData] = await Promise.all([modelsApi.list(), settingsApi.get()]);

      // Check URL params for agent/provider/model
      const agentId = searchParams.get('agent');
      const urlProvider = searchParams.get('provider');
      const urlModel = searchParams.get('model');

      // If agent is specified, fetch agent details
      if (agentId) {
        try {
          const agentData = await agentsApi.get(agentId);
          setCurrentAgent(agentData);
          setAgentId(agentData.id); // Set agentId for chat requests

          // Resolve "default" provider/model to actual values
          let agentProvider = agentData.provider;
          let agentModel = agentData.model;

          // If provider is "default", use settings default or first configured
          if (agentProvider === 'default') {
            if (
              settingsData.defaultProvider &&
              modelsData.configuredProviders.includes(settingsData.defaultProvider)
            ) {
              agentProvider = settingsData.defaultProvider;
            } else if (modelsData.configuredProviders.length > 0) {
              agentProvider = modelsData.configuredProviders[0]!;
            }
          }

          // If model is "default", use settings default or first model of provider
          if (agentModel === 'default') {
            if (settingsData.defaultModel) {
              agentModel = settingsData.defaultModel;
            } else {
              const firstModel = modelsData.models.find((m) => m.provider === agentProvider);
              if (firstModel) agentModel = firstModel.id;
            }
          }

          setProvider(agentProvider);
          setModel(agentModel);
          return; // Agent takes priority
        } catch {
          // Agent not found, continue with URL params or defaults
        }
      }

      // Use URL params if provided
      if (urlProvider && modelsData.configuredProviders.includes(urlProvider)) {
        setProvider(urlProvider);
        if (urlModel) {
          setModel(urlModel);
        } else {
          // Set first model of provider
          const firstModel = modelsData.models.find((m) => m.provider === urlProvider);
          if (firstModel) setModel(firstModel.id);
        }
        return;
      }

      // Use settings default if available
      if (
        settingsData.defaultProvider &&
        modelsData.configuredProviders.includes(settingsData.defaultProvider)
      ) {
        setProvider(settingsData.defaultProvider);
        if (settingsData.defaultModel) {
          setModel(settingsData.defaultModel);
        } else {
          const firstModel = modelsData.models.find(
            (m) => m.provider === settingsData.defaultProvider
          );
          if (firstModel) setModel(firstModel.id);
        }
        return;
      }

      // Fallback to first configured provider (fetchData only runs when provider is empty)
      if (modelsData.configuredProviders.length > 0) {
        const firstProvider = modelsData.configuredProviders[0]!;
        const firstModel = modelsData.models.find((m) => m.provider === firstProvider);
        if (firstModel) {
          setProvider(firstProvider);
          setModel(firstModel.id);
        }
      }
    } catch {
      // API client handles error reporting
    }
  };

  // Load conversation from URL ?conversationId= param (e.g. from Sidebar Recent click)
  useEffect(() => {
    const convId = searchParams.get('conversationId');
    if (convId) {
      handleLoadConversation(convId);
    }
  }, [searchParams]); // handleLoadConversation stable ref from closure

  // Auto-scroll to bottom when new messages or streaming content arrives
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, progressEvents, suggestions, extractedMemories, channelMessages]);

  const handleNewChat = () => {
    // Create a new session — saves current conversation to session map
    createSession();
    setCurrentAgent(null);
    setAgentId(null);
    setSearchParams({});
    // Reset channel mode
    setIsChannelMode(false);
    setActiveConv(null);
    setChannelInfo(null);
    setChannelMessages([]);
    // Reset backend agent context so the new session uses the current provider/model.
    // Without this, the first message in a new chat may use stale agent config
    // because the UI shows the correct provider/model but the backend agent
    // hasn't been re-initialized with it.
    ignoreError(chatApi.resetContext(provider, model), 'chatpage:resetContext');
    // Auto-focus chat input so user can start typing immediately
    chatInputRef.current?.focus();
  };

  const handleLoadConversation = async (id: string) => {
    try {
      const {
        conversation: conv,
        messages: unified,
        channelInfo: chInfo,
      } = await chatApi.getUnifiedHistory(id);

      if (conv.source === 'channel') {
        // Channel mode: show unified history in separate state, not useChatStore
        setActiveConv({ ...conv, id, source: 'channel' } as Conversation);
        setChannelInfo(chInfo ?? null);
        setIsChannelMode(true);
        setChannelMessages(
          unified
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .map((m) => ({
              id: m.id,
              role: m.role as 'user' | 'assistant',
              content: m.content,
              timestamp: m.createdAt,
              direction: m.direction,
              senderName: m.senderName,
            }))
        );
        // Also set the session so the sidebar highlights correctly
        loadConversation(id, []);
        // v7.2: Restore provider/model from conversation metadata
        if (conv.provider) {
          setProvider(conv.provider);
          if (conv.model) {
            setModel(conv.model);
          }
        }
        setSearchParams({});
      } else {
        // Web mode: load into useChatStore as usual
        setIsChannelMode(false);
        setActiveConv(null);
        setChannelInfo(null);
        setChannelMessages([]);
        const msgs = unified
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({
            id: m.id,
            role: m.role as 'user' | 'assistant',
            content: m.content,
            timestamp: m.createdAt,
            toolCalls: (m.toolCalls ?? undefined) as
              Array<{ id: string; name: string; arguments: Record<string, unknown> }> | undefined,
            provider: m.provider ?? undefined,
            model: m.model ?? undefined,
            isError: m.isError,
            attachments: m.attachments ?? undefined,
          }));
        if (msgs.length > 0) {
          loadConversation(id, msgs);
        } else {
          // DB has no messages (early persist only) — try in-memory session
          switchSession(id);
        }
        // v7.2: Restore provider/model from conversation metadata
        if (conv.provider) {
          setProvider(conv.provider);
          if (conv.model) {
            setModel(conv.model);
          }
        }
        setSearchParams({});
      }
      setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'instant' }), 50);
    } catch {
      // Fallback — just set the session ID so next message continues correctly
      setIsChannelMode(false);
      setActiveConv(null);
      loadConversation(id, []);
    }
  };

  const handleSendChannelMessage = useCallback(
    async (text: string) => {
      if (!activeConv) return;
      // Optimistically append the user message
      const optimisticId = `optimistic:${Date.now()}`;
      setChannelMessages((prev) => [
        ...prev,
        {
          id: optimisticId,
          role: 'user',
          content: text,
          timestamp: new Date().toISOString(),
          direction: 'inbound' as const,
        },
      ]);
      try {
        await chatApi.sendChannelMessage(activeConv.id, text);
      } catch {
        // Remove optimistic message on failure
        setChannelMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      }
    },
    [activeConv]
  );

  // Extract agent display name (remove emoji if present)
  const agentDisplayName =
    currentAgent?.name?.match(/^(\p{Emoji})\s*(.+)$/u)?.[2] ?? currentAgent?.name;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Main chat area — ConversationSidebar moved to left Sidebar */}
      <div className="flex flex-col flex-1 min-w-0">
        {/* Header */}
        <header className="flex items-center justify-between px-4 py-3 sm:px-6 sm:py-4 border-b border-white/10 bg-[#151518]">
          <div className="flex items-center gap-4">
            <div>
              <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary flex items-center gap-2">
                {isChannelMode ? (
                  <>
                    {activeConv?.channelPlatform === 'telegram' ? (
                      <Telegram className="w-5 h-5 text-primary" />
                    ) : activeConv?.channelPlatform === 'whatsapp' ? (
                      <WhatsApp className="w-5 h-5 text-primary" />
                    ) : (
                      <MessageSquare className="w-5 h-5 text-primary" />
                    )}
                    {activeConv?.title ?? activeConv?.channelSenderName ?? 'Channel Chat'}
                    <span className="px-1.5 py-0.5 text-xs font-medium bg-primary/10 text-primary rounded-full capitalize">
                      {activeConv?.channelPlatform ?? 'channel'}
                    </span>
                  </>
                ) : currentAgent ? (
                  <>
                    <Bot className="w-5 h-5 text-primary" />
                    {agentDisplayName}
                  </>
                ) : (
                  'Grok 2.0'
                )}
              </h2>
              <p className="text-sm text-text-muted dark:text-dark-text-muted">
                {isChannelMode ? (
                  `${activeConv?.channelSenderName ? `with ${activeConv.channelSenderName} · ` : ''}Messages go to ${activeConv?.channelPlatform ?? 'channel'}`
                ) : (
                  'Your AI assistant'
                )}
              </p>
            </div>

          </div>

          {/* Start a fresh conversation */}
          <button
            onClick={handleNewChat}
            className="rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm font-medium text-zinc-100 transition hover:bg-white/10"
            title="Start a new chat"
          >
            + New chat
          </button>
        </header>

        {/* Channel mode message list */}
        {isChannelMode && <ChannelMessageList messages={channelMessages} ref={messagesEndRef} />}

        {/* Messages */}
        {!isChannelMode && (
          <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            {messages.length === 0 ? (
              <ChatStarterPrompts
                show
                onSend={sendMessage}
                onDraftQuestions={(text) => chatInputRef.current?.setValue(text)}
              />
            ) : (
              <>
                <MessageList
                  messages={messages}
                  onRetry={retryLastMessage}
                  canRetry={!!lastFailedMessage && !isLoading}
                  workspaceId={workspaceId || sessionId}
                  onSuggestionSelect={(_title, detail) => {
                    clearSuggestions();
                    chatInputRef.current?.setValue(detail);
                  }}
                />

                {/* Streaming content and progress */}
                {!timelineMode && (
                  <StreamingResponseArea
                    isLoading={isLoading}
                    streamingContent={streamingContent}
                    thinkingContent={thinkingContent}
                    isThinking={isThinking}
                    progressEvents={progressEvents}
                  />
                )}

                {/* Timeline mode — full chronological event stream */}
                {timelineMode && isLoading && (
                  <div className="mt-4 p-4 bg-bg-secondary dark:bg-dark-bg-secondary rounded-lg border border-border dark:border-dark-border">
                    <ChatTimeline
                      events={progressEvents}
                      isLoading={isLoading}
                      streamingContent={streamingContent}
                      isThinking={isThinking}
                      thinkingContent={thinkingContent}
                    />
                  </div>
                )}

                {!isLoading && extractedMemories.length > 0 && messages.length > 0 && (
                  <div className="px-4">
                    <MemoryCards
                      memories={extractedMemories}
                      onAccept={acceptMemory}
                      onReject={rejectMemory}
                    />
                  </div>
                )}

                {!isLoading && suggestions.length > 0 && messages.length > 0 && (
                  <div className="px-4">
                    <SuggestionChips
                      suggestions={suggestions}
                      onSelect={(s) => {
                        clearSuggestions();
                        chatInputRef.current?.setValue(s.detail);
                      }}
                    />
                  </div>
                )}

                <div ref={messagesEndRef} />
              </>
            )}
          </div>
        )}

        {/* Error display (web mode only) */}
        {!isChannelMode && error && (
          <div className="mx-4 sm:mx-6 mb-4 px-4 py-2 bg-error/10 border border-error/20 rounded-lg text-error text-sm">
            {error}
          </div>
        )}

        {/* Input */}
        <div className="px-4 py-4 sm:px-6 border-t border-white/10 bg-[#151518]">
          <ChatInput
            ref={chatInputRef}
            onSend={isChannelMode ? handleSendChannelMessage : sendMessage}
            onStop={cancelRequest}
            isLoading={isLoading}
            placeholder={
              isChannelMode ? `Message ${activeConv?.channelPlatform ?? 'channel'}…` : undefined
            }
          />
        </div>

        {/* Execution Approval Dialog */}
        {pendingApproval && (
          <Suspense fallback={null}>
            <ExecutionApprovalDialog approval={pendingApproval} onResolve={resolveApproval} />
          </Suspense>
        )}
      </div>{' '}
      {/* end main chat area */}
    </div>
  );
}
