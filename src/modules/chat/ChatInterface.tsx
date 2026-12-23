import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { ArrowDownIcon, Settings2 } from 'lucide-react';

import { useTasksSettings } from '@/modules/task-master';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import PermissionContext from '@/modules/chat/context/PermissionContext';
import { api } from '@/shared/api';
import { CLAUDE_ACCOUNTS_CHANGED_EVENT } from '@/shared/sessionEvents';
import { getAgentMark } from '@/shared/utils';
import type {
  ChatMessage,
  ClaudeAccount,
  ConversationCutPoint,
  LLMProvider,
  Project,
  ProjectSession,
  SessionEstablishedContext,
  SessionNavigationOptions,
} from '@/shared/types';
import { useChatProviderState } from '@/modules/chat/hooks/useChatProviderState';
import { useScheduledMessages } from '@/modules/chat/composer/useScheduledMessages';
import { useChatSessionState } from '@/modules/chat/hooks/useChatSessionState';
import { useBackgroundAgentActivity } from '@/modules/chat/hooks/useBackgroundAgentActivity';
import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import { usePendingApprovalRecovery } from '@/modules/chat/hooks/usePendingApprovalRecovery';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { isLastUserMessage, useMovedMessageCut } from '@/modules/chat/hooks/useMovedMessageCut';
import { useQuoteActions } from '@/modules/chat/hooks/useQuoteActions';
import { useSessionStore } from '@/modules/chat/hooks/useSessionStore';
import {
  useProcessingSessions,
  useSessionProtectionActions,
} from '@/shared/context/SessionProtectionContext';
import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import QuoteSelectionMenu from '@/modules/chat/transcript/QuoteSelectionMenu';
import ChatComposer from '@/modules/chat/composer/ChatComposer';
import CommandResultModal from '@/modules/chat/modals/CommandResultModal';
import ForwardMessageModal from '@/modules/chat/modals/ForwardMessageModal';
import SessionSettingsModal from '@/modules/chat/modals/SessionSettingsModal';
import { SESSION_SETTINGS_SLOT_ID } from '@/modules/chat/settings/sessionSettingsSlot';

type ChatInterfaceProps = {
  isActive: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => boolean;
  onFileOpen?: (filePath: string, diffInfo?: any) => void;
  onNavigateToSession?: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  /** 사이드바의 새 세션처럼 프로젝트에 빈 새 세션을 연다. 답변 인용을 새 세션으로 가져갈 때 쓴다. */
  onStartNewSession?: (project: Project) => void;
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings?: () => void;
  showRawParameters?: boolean;
  showThinking?: boolean;
  sendByCtrlEnter?: boolean;
  externalMessageUpdate?: number;
  newSessionTrigger?: number;
  onTaskClick?: (...args: unknown[]) => void;
  onShowAllTasks?: (() => void) | null;
};

/**
 * Used by the project-workspace module (via the chat barrel) to render a
 * project session's chat tab; it owns the session, provider, realtime and
 * composer state that ChatMessagesPane and ChatComposer render.
 */
function ChatInterface({
  isActive,
  selectedProject,
  selectedSession,
  ws,
  sendMessage,
  onFileOpen,
  onNavigateToSession,
  onStartNewSession,
  onSessionEstablished,
  onShowSettings,
  showRawParameters,
  showThinking,
  sendByCtrlEnter,
  externalMessageUpdate,
  newSessionTrigger,
  onShowAllTasks,
}: ChatInterfaceProps) {
  const { tasksEnabled, isTaskMasterInstalled } = useTasksSettings();
  const { subscribe } = useWebSocket();
  const { t } = useTranslation('chat');
  const processingSessions = useProcessingSessions();
  const {
    markSessionProcessing: onSessionProcessing,
    markSessionIdle: onSessionIdle,
  } = useSessionProtectionActions();

  const sessionStore = useSessionStore();
  const streamTimerRef = useRef<number | null>(null);
  /**
   * 세션별 스트리밍 버퍼.
   *
   * 예전에는 문자열 하나였다. 그래서 보고 있지 않은 세션의 토큰 조각은 이
   * 버퍼를 타지 못하고 조각 그대로 하나씩 대화에 쌓였고, 그 세션으로 돌아오면
   * 한 문장이 여러 블록으로 토막 나 보였다. 세션마다 따로 모아야 한다.
   */
  const accumulatedStreamRef = useRef(new Map<string, { text: string; provider: LLMProvider }>());
  // When each session's `chat.subscribe` was last sent; idle acks older than
  // a later local request are discarded as stale.
  const statusCheckSentAtRef = useRef(new Map<string, number>());
  // Highest live `seq` observed per session. Written by the realtime handler
  // on every sequenced frame, read whenever a `chat.subscribe` is sent so the
  // server replays only the events this client actually missed.
  const lastSeqRef = useRef(new Map<string, number>());

  const resetStreamingState = useCallback(() => {
    if (streamTimerRef.current) {
      clearTimeout(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    // 버퍼는 비우지 않는다. 새 세션을 열었다고 다른 세션이 받고 있던 답을
    // 중간부터 잘라버릴 이유가 없고, 각 버퍼는 그 세션이 끝날 때 정리된다.
  }, []);

  const {
    provider,
    setProvider,
    providerModels,
    setStoredProviderModel,
    currentProviderEffort,
    currentProviderEffortOptions,
    currentProviderModel,
    currentProviderModelOptions,
    permissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    availablePermissionModes,
    selectPermissionMode,
    cyclePermissionMode,
    providerModelCatalog,
    providerModelsLoading,
    providerModelActions,
    selectProviderModel,
    selectProviderEffort,
    resolvePermissionModeForProvider,
    supportsMessageEditing,
    supportsSessionForking,
    supportsSteering,
  } = useChatProviderState({
    selectedSession,
    selectedProject,
  });

  const {
    chatMessages,
    addMessage,
    sessionActivity,
    isProcessing,
    canAbortSession,
    currentSessionId,
    setCurrentSessionId,
    isLoadingSessionMessages,
    isLoadingMoreMessages,
    hasMoreMessages,
    totalMessages,
    isUserScrolledUp,
    setIsUserScrolledUp,
    tokenBudget,
    setTokenBudget,
    visibleMessageCount,
    visibleMessages,
    loadEarlierMessages,
    loadAllMessages,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    showLoadAllOverlay,
    createDiff,
    scrollContainerRef,
    scrollToBottom,
    scrollToBottomAndReset,
    handleTopReach,
    requestLatestMessages,
  } = useChatSessionState({
    isActive,
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    externalMessageUpdate,
    newSessionTrigger,
    processingSessions,
    onSessionIdle,
    resetStreamingState,
    statusCheckSentAtRef,
    lastSeqRef,
    sessionStore,
  });

  // Brand-new conversation: the composer allocated a stable session id via
  // the session gateway before the first send. Record it locally and put it
  // in the URL — this id never changes again, so there is no later handoff.
  const handleSessionEstablished = useCallback<NonNullable<ChatInterfaceProps['onSessionEstablished']>>((sessionId, context) => {
    setCurrentSessionId(sessionId);
    onSessionEstablished?.(sessionId, context);
    onNavigateToSession?.(sessionId);
  }, [setCurrentSessionId, onSessionEstablished, onNavigateToSession]);

  // Claude 계정 선택. 새 대화(세션 없음)에서만 뜻이 있다 — 세션이 생기면 그
  // 세션의 계정이 기준이라 이 값은 더 이상 쓰이지 않는다(buildSendOptions 참고).
  const isNewClaudeChat = provider === 'claude' && !selectedSession && !currentSessionId;
  const [claudeAccountId, setClaudeAccountId] = useState('');
  // 로그인 계정과 로컬 모델. 모델 목록에 로컬 모델이 함께 나오므로 어느 CLI 를 고른 상태든 읽어 둔다.
  const [claudeAccounts, setClaudeAccounts] = useState<ClaudeAccount[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await api.providers.claudeAccounts();
        const body = await response.json();
        if (!cancelled && Array.isArray(body?.data)) {
          setClaudeAccounts(body.data);
        }
      } catch (error) {
        console.error('Failed to load Claude accounts:', error);
      }
    };
    void load();
    window.addEventListener(CLAUDE_ACCOUNTS_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(CLAUDE_ACCOUNTS_CHANGED_EVENT, load);
    };
  }, []);

  // 로컬 모델로 도는 대화에는 그 모델 하나뿐이다. 이미 시작한 대화는 세션에 적힌 계정으로,
  // 방금 시작해 아직 그것을 받지 못했으면 모델 이름으로 알아본다.
  const sessionLocalAccountId = selectedSession?.localModel?.accountId;
  const localModel = provider !== 'claude' ? undefined : claudeAccounts.find((account) => account.local && (
    isNewClaudeChat
      ? account.id === claudeAccountId
      : sessionLocalAccountId ? account.id === sessionLocalAccountId : account.local.model === currentProviderModel
  ))?.local;
  const activeModel = localModel?.model ?? currentProviderModel;
  const activeModelOptions = useMemo(
    () => (localModel ? [{ value: localModel.model, label: localModel.model }] : currentProviderModelOptions),
    [currentProviderModelOptions, localModel],
  );

  const {
    input,
    setInput,
    textareaRef,
    inputHighlightRef,
    isTextareaExpanded,
    commandMenuKind,
    isLoadingSkills,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    sessionMention,
    attachedFiles,
    setAttachedFiles,
    fileErrors,
    getRootProps,
    getInputProps,
    isDragActive,
    openAttachmentPicker,
    handleSubmit,
    queuedDrafts,
    editQueuedDraft,
    deleteQueuedDraft,
    canSteerQueuedDrafts,
    steerQueuedDraft,
    pendingSteers,
    handleSteerOutcome,
    handleVoiceTranscript,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    handleTextareaClick,
    handleTextareaInput,
    syncInputOverlayScroll,
    handleClearInput,
    handleAbortSession,
    handlePermissionDecision,
    handleGrantToolPermission,
    handleInputFocusChange,
    handleCompositionStart,
    handleCompositionEnd,
    isInputFocused,
    commandModalPayload,
    closeCommandModal,
    showCostModal,
    editingAnchorId,
    editingMode,
    beginEditMessage,
    beginCutFromAnchor,
    armCut,
    cancelEditMessage: cancelComposerEdit,
  } = useChatComposerState({
    selectedProject,
    selectedSession,
    currentSessionId,
    provider,
    permissionMode,
    cyclePermissionMode,
    currentProviderModel: activeModel,
    currentProviderEffort,
    currentClaudeAccountId: isNewClaudeChat ? claudeAccountId : undefined,
    isLoading: isProcessing,
    supportsSteering,
    processingSessions,
    canAbortSession,
    tokenBudget,
    sendMessage,
    sendByCtrlEnter,
    onSessionProcessing,
    onSessionEstablished: handleSessionEstablished,
    onFileOpen,
    onShowSettings,
    scrollToBottom,
    addMessage,
    setIsUserScrolledUp,
    setPendingPermissionRequests,
    resolvePermissionModeForProvider,
  });

  // On WebSocket reconnect, request a bounded persisted-tail sync (deferred
  // while Chat is hidden), then re-subscribe — the
  // `chat_subscribed` ack restores or clears the activity indicator, replays
  // missed live events, and re-attaches a still-running stream to this socket.
  const handleWebSocketReconnect = useCallback(async () => {
    if (!selectedProject || !selectedSession) return;
    await requestLatestMessages(selectedSession.id, isActive);
    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{
        sessionId: selectedSession.id,
        lastSeq: lastSeqRef.current.get(selectedSession.id) ?? 0,
      }],
    });
  }, [isActive, requestLatestMessages, selectedProject, selectedSession, sendMessage]);

  // 브라우저 밖에서 시작된 턴(텔레그램·예약 메시지)에 이 소켓을 붙인다.
  // 구독하기 전까지 그 턴의 이벤트는 이쪽으로 오지 않는다 — 보낸 글도 보이지
  // 않고, 승인 요청은 아무에게도 닿지 못한 채 시간이 지나 거부로 끝난다.
  const handleExternalRunStarted = useCallback((sessionId: string) => {
    // `seq` 는 실행마다 1 부터 다시 센다. 지난 턴에서 올려 둔 값을 그대로 보내면
    // 이번 턴의 이벤트가 전부 "이미 본 것"으로 걸러진다. 이 턴은 아직 하나도 본
    // 적이 없으므로 0 에서 시작한다.
    lastSeqRef.current.delete(sessionId);
    statusCheckSentAtRef.current.set(sessionId, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{ sessionId, lastSeq: 0 }],
    });
  }, [sendMessage]);

  const resubscribeSession = useCallback((sessionId: string) => {
    statusCheckSentAtRef.current.set(sessionId, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{ sessionId, lastSeq: lastSeqRef.current.get(sessionId) ?? 0 }],
    });
  }, [sendMessage]);
  usePendingApprovalRecovery(selectedSession?.id ?? null, pendingPermissionRequests, resubscribeSession);

  useChatRealtimeHandlers({
    isActive,
    subscribe,
    provider,
    selectedSession,
    currentSessionId,
    setTokenBudget,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    streamTimerRef,
    accumulatedStreamRef,
    lastSeqRef,
    statusCheckSentAtRef,
    onSessionProcessing,
    onSessionIdle,
    onWebSocketReconnect: handleWebSocketReconnect,
    onExternalRunStarted: handleExternalRunStarted,
    requestLatestMessages,
    sessionStore,
    onSteerOutcome: handleSteerOutcome,
  });

  useEffect(() => {
    if (!canAbortSession) {
      return;
    }

    const handleGlobalEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) {
        return;
      }

      event.preventDefault();
      handleAbortSession();
    };

    document.addEventListener('keydown', handleGlobalEscape, { capture: true });
    return () => {
      document.removeEventListener('keydown', handleGlobalEscape, { capture: true });
    };
  }, [canAbortSession, handleAbortSession]);

  useEffect(() => {
    return () => {
      resetStreamingState();
    };
  }, [resetStreamingState]);

  /**
   * Branches the conversation into a new session that ends at this message,
   * then opens it. The session being viewed is left exactly as it was.
   */
  const handleForkFromMessage = useCallback(async (message: ChatMessage) => {
    const anchorId = message.transcriptAnchorId;
    const sourceSessionId = selectedSession?.id;
    if (!anchorId || !sourceSessionId) return;

    try {
      const response = await api.forkSession(sourceSessionId, { upToAnchorId: anchorId });
      const payload = await response.json();
      const forkedSessionId = payload?.data?.sessionId;
      if (!response.ok || typeof forkedSessionId !== 'string') {
        throw new Error(payload?.message || `HTTP ${response.status}`);
      }
      onNavigateToSession?.(forkedSessionId);
    } catch (error) {
      console.error('Error forking session:', error);
    }
  }, [onNavigateToSession, selectedSession?.id]);

  /**
   * The already-sent user turns the token-usage modal offers as cut points.
   *
   * Only turns carrying a transcript anchor qualify — without one the provider
   * has nothing to resume through, so offering them would be a dead button.
   */
  const conversationCutPoints = useMemo<ConversationCutPoint[]>(() => {
    if (!supportsMessageEditing) return [];

    return chatMessages.flatMap((message) => {
      if (message.type !== 'user' || !message.transcriptAnchorId) return [];
      const preview = (message.content || '').replace(/\s+/g, ' ').trim();
      return [{
        anchorId: message.transcriptAnchorId,
        preview: preview || t('misc.cutPointNoText', { defaultValue: '(no text)' }),
        timestamp: message.timestamp as ConversationCutPoint['timestamp'],
      }];
    });
  }, [chatMessages, supportsMessageEditing, t]);

  /** Sends `/compact` as an ordinary turn — every provider CLI owns the command itself. */
  const handleCompactConversation = useCallback(() => {
    closeCommandModal();
    void handleSubmit(
      // 버튼에서 보내는 것이라 진짜 폼 이벤트가 없다. handleSubmit 이 쓰는
      // 것은 preventDefault 하나뿐이다.
      { preventDefault: () => undefined } as unknown as React.FormEvent<HTMLFormElement>,
      { content: '/compact', attachments: [] },
    );
  }, [closeCommandModal, handleSubmit]);

  const handleCutConversationFrom = useCallback((anchorId: string) => {
    closeCommandModal();
    beginCutFromAnchor(anchorId);
  }, [beginCutFromAnchor, closeCommandModal]);

  const { scheduledMessages, schedule: scheduleMessage, cancel: cancelScheduledMessage, refresh: refreshScheduledMessages } =
    useScheduledMessages(currentSessionId || selectedSession?.id || null);
  // AI 가 답에 남긴 예약 줄은 실행이 끝날 때 서버가 건다. 답이 끝나면 목록을 다시 읽는다.
  const wasProcessingRef = useRef(isProcessing);
  useEffect(() => {
    if (wasProcessingRef.current && !isProcessing) {
      void refreshScheduledMessages();
    }
    wasProcessingRef.current = isProcessing;
  }, [isProcessing, refreshScheduledMessages]);

  /**
   * Hands the composer's current text to the server to send later, and clears
   * the box as a send would — the message has left the composer either way.
   */
  const handleScheduleMessage = useCallback(async (scheduledFor: Date, targetSessionId?: string | null) => {
    const content = input.trim();
    if (!content) return;

    const scheduled = await scheduleMessage({
      content,
      scheduledFor,
      options: { model: activeModel, effort: currentProviderEffort, permissionMode },
      targetSessionId,
    });
    if (scheduled) {
      setInput('');
    }
  }, [activeModel, currentProviderEffort, input, permissionMode, scheduleMessage, setInput]);

  // 다른 대화로 옮기려고 고른 글. 있으면 옮기기 창이 열린다.
  const [forwardingMessage, setForwardingMessage] = useState<ChatMessage | null>(null);
  const { cutMovedMessage, forgetMovedMessage } = useMovedMessageCut({
    sessionId: selectedSession?.id || currentSessionId || null,
    chatMessages,
    isProcessing,
    editingAnchorId,
    armCut,
  });
  const cancelEditMessage = useCallback(() => {
    forgetMovedMessage();
    cancelComposerEdit();
  }, [cancelComposerEdit, forgetMovedMessage]);
  // 잘못 보낸 글로 돌고 있는 일도 함께 멈춘다.
  const handleRemoveForwarded = useCallback((message: ChatMessage) => {
    if (isProcessing) handleAbortSession();
    cutMovedMessage(message);
  }, [cutMovedMessage, handleAbortSession, isProcessing]);
  // 빼면 그 뒤도 함께 지워지므로, 마지막에 보낸 글일 때만 뺄 수 있게 한다.
  const canRemoveForwarded = supportsMessageEditing && forwardingMessage !== null
    && isLastUserMessage(chatMessages, forwardingMessage);

  // 답변에서 고른 글을 이 입력창이나 새 세션의 입력창에 인용한다.
  const { handleQuoteInReply, handleQuoteInNewSession } = useQuoteActions({
    setInput,
    textareaRef,
    newSession: selectedProject && onStartNewSession ? {
      project: selectedProject,
      onStartNewSession,
      sourceSessionId: selectedSession?.id || currentSessionId || null,
      sourceTitle: String(selectedSession?.summary || selectedSession?.title || '') || t('quote.untitledSource'),
      isEditingSentMessage: Boolean(editingAnchorId),
      cancelEditMessage,
    } : null,
  });

  const permissionContextValue = useMemo(() => ({
    pendingPermissionRequests,
    handlePermissionDecision,
  }), [pendingPermissionRequests, handlePermissionDecision]);

  // A composer pick becomes the default for new chats and, when a session is
  // open, is recorded against that session so reopening it restores this model.
  const handleSelectComposerModel = useCallback(async (model: string) => {
    try {
      await selectProviderModel(provider, model, currentSessionId || selectedSession?.id || null);
    } catch (error) {
      console.error('Error changing the active session model:', error);
    }
  }, [currentSessionId, provider, selectProviderModel, selectedSession?.id]);

  const handleSelectComposerEffort = useCallback(async (effort: string) => {
    try {
      await selectProviderEffort(provider, effort, currentSessionId || selectedSession?.id || null);
    } catch (error) {
      console.error('Error changing the active session reasoning effort:', error);
    }
  }, [currentSessionId, provider, selectProviderEffort, selectedSession?.id]);

  // Background agents outlive the turn that launched them, so the status tab
  // falls back to them once the turn itself has completed.
  const backgroundAgentActivity = useBackgroundAgentActivity(chatMessages, sessionActivity);
  const composerActivity = sessionActivity ?? backgroundAgentActivity;

  // Mirrors ChatComposer's own visibility check so the message pane can
  // reserve enough bottom space to keep the floating status tab from
  // overlapping the last message.
  const hasActivityIndicator = Boolean(composerActivity && pendingPermissionRequests.length === 0);

  // 로컬 모델도 Claude 실행기로 돌아 provider 는 `claude` 다. 이름과 아이콘만 따로 고른다.
  const answeringLocalModel = localModel ?? selectedSession?.localModel;
  const agentMark = getAgentMark(provider, answeringLocalModel);
  const selectedProviderLabel = answeringLocalModel
    ? answeringLocalModel.name
    : provider === 'cursor'
      ? t('messageTypes.cursor')
      : provider === 'codex'
        ? t('messageTypes.codex')
        : provider === 'opencode'
            ? t('messageTypes.opencode', { defaultValue: 'OpenCode' })
          : t('messageTypes.claude');

  // 세션 설정 단추는 워크스페이스 헤더의 빈자리에 그린다. 설정 창이 바꾸는 권한과
  // 메시지 목록은 이 화면의 상태라, 창은 여기서 띄운다.
  const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false);
  const [sessionSettingsSlot, setSessionSettingsSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setSessionSettingsSlot(document.getElementById(SESSION_SETTINGS_SLOT_ID));
  }, []);

  if (!selectedProject) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center text-muted-foreground">
          <p className="text-sm">
            {t('projectSelection.startChatWithProvider', {
              provider: selectedProviderLabel,
              defaultValue: 'Select a project to start chatting with {{provider}}',
            })}
          </p>
        </div>
      </div>
    );
  }

  const settingsSessionId = selectedSession?.id ?? null;
  const sessionSettingsButton = settingsSessionId ? (
    <button
      type="button"
      onClick={() => setSessionSettingsOpen(true)}
      title={t('sessionSettings.title')}
      aria-label={t('sessionSettings.title')}
      className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent/80 hover:text-foreground"
    >
      <Settings2 className="h-4 w-4" />
    </button>
  ) : null;

  return (
    <PermissionContext.Provider value={permissionContextValue}>
      {isActive && sessionSettingsSlot && sessionSettingsButton && createPortal(sessionSettingsButton, sessionSettingsSlot)}
      {settingsSessionId && (
        <SessionSettingsModal
          open={sessionSettingsOpen}
          onOpenChange={setSessionSettingsOpen}
          sessionId={settingsSessionId}
          sessionName={String(selectedSession?.summary ?? '')}
          provider={provider}
          providerLabel={selectedProviderLabel}
          model={activeModel}
          project={selectedProject}
          permissionMode={permissionMode}
          permissionModes={availablePermissionModes}
          onSelectPermissionMode={selectPermissionMode}
          supportsMove={supportsSessionForking}
          isProcessing={isProcessing}
          messages={chatMessages}
          allMessagesLoaded={allMessagesLoaded}
          onLoadAllMessages={loadAllMessages}
        />
      )}
      <div className="flex h-full min-h-0 flex-col">
        <ChatMessagesPane
          scrollContainerRef={scrollContainerRef}
          // Not redundant with the `scroll` listener. A first page is 20 rows,
          // tool results fold into their calls, and the "load earlier" link is
          // hidden while more pages exist — so a short transcript is often not
          // scrollable at all and never emits `scroll`. Wheel and touch are
          // then the only way to reach the top pager or the "load all" overlay.
          // Only the top-reach half runs here: the follow-bottom decision must
          // wait for the `scroll` event, after the browser has applied the input.
          onWheel={handleTopReach}
          onTouchMove={handleTopReach}
          isLoadingSessionMessages={isLoadingSessionMessages}
          isProcessing={isProcessing}
          hasActivityIndicator={hasActivityIndicator}
          chatMessages={chatMessages}
          selectedSession={selectedSession}
          currentSessionId={currentSessionId}
          provider={provider}
          agentMark={agentMark}
          agentName={answeringLocalModel?.name}
          setProvider={setProvider}
          textareaRef={textareaRef}
          providerModels={providerModels}
          setProviderModel={setStoredProviderModel}
          providerModelCatalog={providerModelCatalog}
          providerModelActions={providerModelActions}
          providerModelsLoading={providerModelsLoading}
          tasksEnabled={tasksEnabled}
          isTaskMasterInstalled={isTaskMasterInstalled}
          onShowAllTasks={onShowAllTasks}
          setInput={setInput}
          claudeAccounts={claudeAccounts}
          claudeAccountId={claudeAccountId}
          onClaudeAccountChange={setClaudeAccountId}
          isLoadingMoreMessages={isLoadingMoreMessages}
          hasMoreMessages={hasMoreMessages}
          totalMessages={totalMessages}
          sessionMessagesCount={chatMessages.length}
          visibleMessageCount={visibleMessageCount}
          visibleMessages={visibleMessages}
          loadEarlierMessages={loadEarlierMessages}
          loadAllMessages={loadAllMessages}
          allMessagesLoaded={allMessagesLoaded}
          isLoadingAllMessages={isLoadingAllMessages}
          loadAllJustFinished={loadAllJustFinished}
          showLoadAllOverlay={showLoadAllOverlay}
          createDiff={createDiff}
          onFileOpen={onFileOpen}
          onShowSettings={onShowSettings}
          onGrantToolPermission={handleGrantToolPermission}
          showRawParameters={showRawParameters}
          showThinking={showThinking}
          selectedProject={selectedProject}
          // Editing replaces the turn and everything after it, so it is only
          // offered when the session is idle — a half-truncated transcript with
          // a live stream writing into it is not recoverable.
          onEditMessage={supportsMessageEditing && !isProcessing ? beginEditMessage : undefined}
          onForkFromMessage={supportsSessionForking ? handleForkFromMessage : undefined}
          onForwardMessage={setForwardingMessage}
        />
        <ForwardMessageModal
          message={forwardingMessage}
          sourceSessionId={selectedSession?.id || currentSessionId || null}
          projectId={selectedProject.projectId}
          onClose={() => setForwardingMessage(null)}
          onOpenTarget={onNavigateToSession}
          onRemoveFromSource={canRemoveForwarded ? handleRemoveForwarded : undefined}
        />
        <QuoteSelectionMenu
          containerRef={scrollContainerRef}
          onQuoteInReply={handleQuoteInReply}
          onQuoteInNewSession={handleQuoteInNewSession}
        />

        <div className="relative flex-shrink-0">
          {isUserScrolledUp && chatMessages.length > 0 && (
            <div className="pointer-events-none absolute -top-11 left-0 right-0 z-20 flex justify-center">
              <button
                type="button"
                onClick={scrollToBottomAndReset}
                aria-label={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
                className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border/50 bg-card text-muted-foreground shadow-sm transition-all duration-200 hover:bg-accent hover:text-foreground"
                title={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
              >
                <ArrowDownIcon className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}

          <ChatComposer
          pendingPermissionRequests={pendingPermissionRequests}
          handlePermissionDecision={handlePermissionDecision}
          handleGrantToolPermission={handleGrantToolPermission}
          activity={composerActivity}
          isLoading={isProcessing}
          onAbortSession={handleAbortSession}
          permissionMode={permissionMode}
          availablePermissionModes={availablePermissionModes}
          onSelectPermissionMode={selectPermissionMode}
          providerLabel={selectedProviderLabel}
          effort={currentProviderEffort}
          availableEffortOptions={localModel ? [] : currentProviderEffortOptions}
          onSelectEffort={handleSelectComposerEffort}
          model={activeModel}
          availableModelOptions={activeModelOptions}
          onSelectModel={handleSelectComposerModel}
          modelsLoading={providerModelsLoading}
          tokenBudget={tokenBudget}
          onShowTokenUsage={showCostModal}
          isEditingSentMessage={Boolean(editingAnchorId)}
          editingMode={editingMode}
          onCancelEditMessage={cancelEditMessage}
          scheduledMessages={scheduledMessages}
          onScheduleMessage={handleScheduleMessage}
          scheduleSourceSessionId={currentSessionId || selectedSession?.id || null}
          onCancelScheduledMessage={cancelScheduledMessage}
          commandMenuKind={commandMenuKind}
          isLoadingSkills={isLoadingSkills}
          onToggleCommandMenu={handleToggleCommandMenu}
          hasInput={Boolean(input.trim())}
          onClearInput={handleClearInput}
          onSubmit={handleSubmit}
          isDragActive={isDragActive}
          queuedDrafts={queuedDrafts}
          onEditQueuedDraft={editQueuedDraft}
          onDeleteQueuedDraft={deleteQueuedDraft}
          canSteerQueuedDrafts={canSteerQueuedDrafts}
          onSteerQueuedDraft={steerQueuedDraft}
          pendingSteers={pendingSteers}
          attachedFiles={attachedFiles}
          onRemoveAttachment={(index) =>
            setAttachedFiles((previous) =>
              previous.filter((_, currentIndex) => currentIndex !== index),
            )
          }
          fileErrors={fileErrors}
          showFileDropdown={showFileDropdown}
          filteredFiles={filteredFiles}
          selectedFileIndex={selectedFileIndex}
          onSelectFile={selectFile}
          sessionMention={sessionMention}
          filteredCommands={filteredCommands}
          selectedCommandIndex={selectedCommandIndex}
          onCommandSelect={handleCommandSelect}
          onCloseCommandMenu={resetCommandMenuState}
          isCommandMenuOpen={showCommandMenu}
          frequentCommands={commandQuery ? [] : frequentCommands}
          getRootProps={getRootProps as (...args: unknown[]) => Record<string, unknown>}
          getInputProps={getInputProps as (...args: unknown[]) => Record<string, unknown>}
          openAttachmentPicker={openAttachmentPicker}
          inputHighlightRef={inputHighlightRef}
          renderInputWithMentions={renderInputWithMentions}
          textareaRef={textareaRef}
          input={input}
          onVoiceTranscript={handleVoiceTranscript}
          onInputChange={handleInputChange}
          onTextareaClick={handleTextareaClick}
          onTextareaKeyDown={handleKeyDown}
          onTextareaPaste={handlePaste}
          onTextareaScrollSync={syncInputOverlayScroll}
          onTextareaInput={handleTextareaInput}
          isInputFocused={isInputFocused}
          onInputFocusChange={handleInputFocusChange}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          placeholder={t('input.placeholder', { provider: selectedProviderLabel })}
          isTextareaExpanded={isTextareaExpanded}
          sendByCtrlEnter={sendByCtrlEnter}
        />
        </div>
      </div>

      <CommandResultModal
        payload={commandModalPayload}
        onClose={closeCommandModal}
        providerModelCatalog={providerModelCatalog}
        providerModelActions={providerModelActions}
        activeProvider={provider}
        activeProviderModel={currentProviderModel}
        currentSessionId={currentSessionId || selectedSession?.id || null}
        onSelectProviderModel={selectProviderModel}
        onCompactConversation={handleCompactConversation}
        conversationCutPoints={conversationCutPoints}
        // 자르기는 대화 모양을 바꾸는 일이라, 편집을 할 수 있는 프로바이더에서만 연다.
        onCutConversationFrom={supportsMessageEditing ? handleCutConversationFrom : undefined}
        // 스트리밍이 쓰고 있는 트랜스크립트는 접지도 자르지도 못한다.
        reduceActionsBusy={isProcessing}
      />
    </PermissionContext.Provider>
  );
}

export default React.memo(ChatInterface);
