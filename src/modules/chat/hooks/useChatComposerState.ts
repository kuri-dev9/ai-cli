import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  Dispatch,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  SetStateAction,
  TouchEvent,
} from 'react';
import { useDropzone } from 'react-dropzone';

import { api } from '@/shared/api';
import { notifyScheduledMessagesChanged } from '@/modules/chat/composer/useScheduledMessages';
import { PROVIDER_PERMISSION_PREFERENCE_KEYS } from '@/shared/constants';
import { readUserPreference } from '@/shared/userSettings';
import { isImageAttachment } from '@/shared/utils';
import type { CommandModalPayload, CostCommandData, HelpCommandData, MarkSessionProcessing, ModelCommandData, PendingSteer, QueuedDraft, SessionActivityMap, SteerOutcome, StatusCommandData,QueuedSendOptions,ChatAttachment,ChatMessage,PendingPermissionRequest,PermissionMode,SessionEstablishedContext,Project,ProjectSession,LLMProvider,SlashCommand } from '@/shared/types';
import { grantClaudeToolPermission } from '@/modules/chat/utils/chatPermissions';
import {
  appendQueuedMessage,
  hydrateChatDrafts,
  readDraftText,
  readQueuedMessages,
  subscribeToChatDrafts,
  writeDraftText,
  writeQueuedMessages,
} from '@/shared/chatDrafts';
import { escapeRegExp } from '@/modules/chat/utils/chatFormatting';
import { useSessionMentions } from '@/modules/chat/hooks/useSessionMentions';
import { useFileMentions } from '@/modules/chat/hooks/useFileMentions';
import { useInputHistory } from '@/modules/chat/hooks/useInputHistory';
import { COMPOSER_INSERT_EVENT } from '@/shared/sessionEvents';
import { isPromptPrefixCommand, useSlashCommands } from '@/modules/chat/hooks/useSlashCommands';

type UseChatComposerStateArgs = {
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  permissionMode: PermissionMode | string;
  cyclePermissionMode: () => void;
  resolvePermissionModeForProvider: (provider: LLMProvider, requestedMode: PermissionMode | string) => PermissionMode;
  /**
   * Model every send and command carries: the open session's model when there
   * is one, otherwise the user's per-provider selection.
   */
  currentProviderModel: string;
  currentProviderEffort: string;
  /** Claude 계정 id. 새 대화(세션 없음)에서 고른 값만 뜻이 있다 — 세션이 있으면 이미 정해졌다. */
  currentClaudeAccountId?: string;
  isLoading: boolean;
  /** 프로바이더 능력표의 값. 실행 중인 턴에 대기 글을 끼워 넣을 수 있는지(`chat.steer`). */
  supportsSteering?: boolean;
  processingSessions?: SessionActivityMap;
  canAbortSession: boolean;
  tokenBudget: Record<string, unknown> | null;
  sendMessage: (message: unknown) => boolean;
  sendByCtrlEnter?: boolean;
  onSessionProcessing?: MarkSessionProcessing;
  /**
   * Invoked with the freshly allocated session id when the user sends the
   * first message of a brand-new conversation. The backend allocates the id
   * via POST /api/providers/sessions BEFORE the websocket send, so the id is
   * stable for the conversation's whole lifetime — the consumer navigates to
   * /session/:id and records it as the current session.
   */
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  scrollToBottom: () => void;
  addMessage: (msg: ChatMessage) => void;
  setIsUserScrolledUp: (isScrolledUp: boolean) => void;
  setPendingPermissionRequests: Dispatch<SetStateAction<PendingPermissionRequest[]>>;
  /**
   * Takes over delivery of a ready message (text plus already-uploaded
   * attachments) instead of the websocket send. The rooms module uses it to
   * post to the room. `fromCommand` marks text a custom slash command expanded
   * into. Rejecting keeps the draft in the composer.
   */
  submitOverride?: (submission: ComposerSubmission) => Promise<void>;
};

/** What `submitOverride` receives. */
type ComposerSubmission = {
  content: string;
  attachments: unknown[];
  fromCommand: boolean;
};

type MentionableFile = {
  name: string;
  path: string;
};

type CommandExecutionResult = {
  type: 'builtin' | 'custom';
  action?: string;
  data?: any;
  content?: string;
  hasBashCommands?: boolean;
  hasFileIncludes?: boolean;
};






const createFakeSubmitEvent = () => {
  return { preventDefault: () => undefined } as unknown as FormEvent<HTMLFormElement>;
};

const MAX_ATTACHMENT_COUNT = 10;
const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;

const uploadAttachmentFiles = async (files: File[]): Promise<unknown[]> => {
  if (files.length === 0) {
    return [];
  }

  const formData = new FormData();
  files.forEach((file) => {
    formData.append('files', file);
  });

  const response = await api.assets.uploadFiles(formData);

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || 'Failed to upload files');
  }

  const result = await response.json();
  if (!Array.isArray(result.attachments) || result.attachments.length !== files.length) {
    throw new Error('File upload returned an incomplete result');
  }
  return result.attachments;
};


/** 입력창이 차지할 수 있는 화면 세로 비율의 상한. */
const TEXTAREA_MAX_VIEWPORT_RATIO = 0.35;

/** 화면이 아주 낮아도 이 높이까지는 보장한다. */
const TEXTAREA_MIN_MAX_HEIGHT = 160;

/**
 * 이 길이를 넘겨 붙여넣은 글은 첨부 파일로 바꾼다.
 *
 * 로그나 스택 트레이스를 통째로 붙이면 입력창이 화면을 덮고, 무엇을 붙였는지
 * 확인하려 스크롤하는 동안 정작 대화가 보이지 않는다. 파일이 되면 한 줄짜리
 * 칩으로 줄어들고 내용은 그대로 전달된다.
 */
const PASTE_TO_FILE_THRESHOLD = 1_500;

/** 길이가 애매해도 줄 수가 많으면 마찬가지로 파일이 낫다. */
const PASTE_TO_FILE_LINE_THRESHOLD = 25;

/** 붙여넣은 글을 첨부로 돌릴지 판단한다. 임계값을 테스트에서 고정하려고 분리했다. */
export function shouldConvertPasteToFile(text: string): boolean {
  if (!text) {
    return false;
  }
  return (
    text.length > PASTE_TO_FILE_THRESHOLD
    || text.split('\n').length > PASTE_TO_FILE_LINE_THRESHOLD
  );
}

/** 첨부 이름. 칩만 보고도 무엇을 붙였는지 가늠할 수 있게 줄 수를 넣는다. */
export function buildPastedFileName(text: string): string {
  return `pasted-${text.split('\n').length}-lines.txt`;
}

/** 턴이 끝나거나 시작된 뒤 대기열을 다시 확인하는 시점들. 서버가 꺼내 가는 데 걸리는 틈을 덮는다. */
const QUEUE_SETTLE_RECHECK_DELAYS_MS = [0, 600, 1_500];

const restoreQueuedDrafts = (sessionKey: string): QueuedDraft[] =>
  // 브라우저 File 객체는 이 컴포저에서만 살아 있다. 업로드된 기술자만 되살아나고,
  // 그것만으로도 다른 기기에서 큐를 이어받아 보낼 수 있다.
  readQueuedMessages(sessionKey).map((saved) => ({
    content: saved.content,
    attachments: [],
    uploadedAttachments: saved.attachments ?? saved.images,
    options: saved.options,
  }));

const toStoredQueuedMessage = (draft: QueuedDraft) => ({
  content: draft.content,
  options: draft.options,
  attachments: draft.uploadedAttachments,
});

const isSendableQueuedDraft = (draft: QueuedDraft): boolean =>
  Boolean(draft.content.trim() || (draft.uploadedAttachments?.length ?? 0) > 0);

/**
 * 끼워 넣을 글의 v4 UUID. 이 id 가 기록의 uuid 가 되므로 진짜 UUID 여야 한다.
 * `crypto.randomUUID` 는 보안 컨텍스트에서만 있어, 같은 망의 폰처럼 http 로 열면
 * `getRandomValues` 로 만든다.
 */
const createSteerMessageId = (): string => {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** 실시간 사용자 글이 이 id 로 끼워 넣은 글의 메아리인지. 이미지가 있으면 `<id>_text_<n>` 처럼 갈라진다. */
const isEchoOfSteer = (echoId: string, messageId: string): boolean =>
  echoId === messageId || echoId.startsWith(`${messageId}_`);

/** 슬래시 명령은 그 자체로 한 턴이라 끼워 넣을 수 없다. */
const isSteerableQueuedDraft = (draft: QueuedDraft): boolean =>
  isSendableQueuedDraft(draft) && !draft.content.trimStart().startsWith('/');

const getNotificationSessionSummary = (
  selectedSession: ProjectSession | null,
  fallbackInput: string,
): string | null => {
  const sessionSummary = selectedSession?.summary || selectedSession?.name || selectedSession?.title;
  if (typeof sessionSummary === 'string' && sessionSummary.trim()) {
    const normalized = sessionSummary.replace(/\s+/g, ' ').trim();
    return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
  }

  const normalizedFallback = fallbackInput.replace(/\s+/g, ' ').trim();
  if (!normalizedFallback) {
    return null;
  }

  return normalizedFallback.length > 80 ? `${normalizedFallback.slice(0, 77)}...` : normalizedFallback;
};

/**
 * Everything ChatComposer needs: input, attachments, mentions, slash commands
 * and the send. Used by chat's ChatInterface, and by the rooms module with a
 * submitOverride that posts to the room instead.
 */
export function useChatComposerState({
  selectedProject,
  selectedSession,
  currentSessionId,
  provider,
  permissionMode,
  cyclePermissionMode,
  resolvePermissionModeForProvider,
  currentProviderModel,
  currentProviderEffort,
  currentClaudeAccountId,
  isLoading,
  supportsSteering = false,
  canAbortSession,
  tokenBudget,
  sendMessage,
  sendByCtrlEnter,
  onSessionProcessing,
  onSessionEstablished,
  onFileOpen,
  onShowSettings,
  scrollToBottom,
  addMessage,
  setIsUserScrolledUp,
  setPendingPermissionRequests,
  submitOverride,
}: UseChatComposerStateArgs) {
  // The composer text together with the chat scope it belongs to. They are one
  // state rather than a value plus a ref because they have to move in lockstep:
  // on a session switch there is one commit where the scope has already changed
  // while the text has not, and anything that persisted the text in that commit
  // would write the previous session's message into the new session's draft.
  // A ref cannot express this — React evaluates a state updater eagerly, so a
  // ref set inside one is already ahead by the time the effects run.
  //
  // Restored synchronously from the draft mirror so a reload shows what was
  // being typed on the first paint rather than after the drafts request lands.
  /**
   * The already-sent message the composer is currently replacing, or null.
   *
   * Holds the anchor rather than the message, because that is all the send
   * needs and it keeps a stale message object from being captured while the
   * transcript refreshes underneath the composer.
   */
  const [editingAnchorId, setEditingAnchorId] = useState<string | null>(null);
  /**
   * Why the composer holds an anchor: the user is rewriting that turn
   * ('edit'), or dropping it and everything after it ('cut').
   *
   * Both ride the same send — the provider resumes through the turn before the
   * anchor either way — so only the wording the composer shows differs.
   */
  const [editingMode, setEditingMode] = useState<'edit' | 'cut'>('edit');

  const [inputState, setInputState] = useState<{ scope: string | null; value: string }>(() => {
    if (typeof window === 'undefined') {
      return { scope: null, value: '' };
    }
    const initialScope = selectedSession?.id || currentSessionId
      || (selectedProject ? `project:${selectedProject.projectId}` : null);
    return {
      scope: initialScope,
      value: initialScope ? readDraftText(initialScope) : '',
    };
  });
  const input = inputState.value;
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [fileErrors, setFileErrors] = useState<Map<string, string>>(new Map());
  const [isTextareaExpanded, setIsTextareaExpanded] = useState(false);
  const [commandModalPayload, setCommandModalPayload] = useState<CommandModalPayload | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputHighlightRef = useRef<HTMLDivElement>(null);
  const textareaLineHeightRef = useRef<number | null>(null);
  const lastAutosizedInputRef = useRef<string | null>(null);
  const handleSubmitRef = useRef<
    ((
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
    ) => Promise<void>) | null
  >(null);
  const inputValueRef = useRef(input);
  /**
   * Whether an IME composition is open in the textarea.
   *
   * A ref, not state: it is read inside the draft subscription and must never
   * re-render the composer. Nothing else in the app tracked composition, which
   * is why an outside restore could tear one apart unnoticed.
   */
  const composingRef = useRef(false);
  // Set while a custom command's expanded text is being submitted, so a
  // submitOverride can tell it apart from text the user typed.
  const submittingCommandRef = useRef(false);
  const selectedProjectId = selectedProject?.projectId;
  // Prefer the stable backend-allocated id (selectedSession.id) but fall back
  // to currentSessionId for a just-established session that hasn't been
  // handed back to the parent's `selectedSession` prop yet.
  const sessionKey = selectedSession?.id || currentSessionId || null;
  // The chat scope a draft belongs to: the open session, or the project for a
  // chat that has not been sent yet and so has no session id. Drafts used to be
  // keyed by project alone, so every session in a project shared one draft.
  const draftScope = sessionKey ?? (selectedProjectId ? `project:${selectedProjectId}` : null);
  const draftScopeRef = useRef(draftScope);
  draftScopeRef.current = draftScope;
  const setInput = useCallback<Dispatch<SetStateAction<string>>>((next) => {
    setInputState((previous) => ({
      scope: draftScopeRef.current,
      value: typeof next === 'function' ? next(previous.value) : next,
    }));
  }, []);
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;

  // Recall writes go through the same pair of stores a send reads: the state
  // (for the render) and inputValueRef (so an immediate Enter submits the
  // recalled text, not a stale value).
  const setInputFromHistory = useCallback((value: string) => {
    setInput(value);
    inputValueRef.current = value;
  }, [setInput]);
  useEffect(() => {
    const handleInsert = (event: Event) => {
      const { detail: text } = event as CustomEvent<string>;
      // 쓰던 글을 지우지 않고 뒤에 잇는다.
      const current = inputValueRef.current;
      const next = `${current}${current && !/\s$/.test(current) ? ' ' : ''}${text}`;
      setInput(next);
      inputValueRef.current = next;
      // 채팅 탭이 다시 보인 뒤에야 초점을 받을 수 있다.
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(next.length, next.length);
      });
    };
    window.addEventListener(COMPOSER_INSERT_EVENT, handleInsert);
    return () => window.removeEventListener(COMPOSER_INSERT_EVENT, handleInsert);
  }, [setInput]);
  const { recordSentMessage, handleHistoryKeyDown } = useInputHistory({
    setInput: setInputFromHistory,
    textareaRef,
    scope: draftScope,
  });

  const [queuedDrafts, setQueuedDrafts] = useState<QueuedDraft[]>(() => {
    if (typeof window === 'undefined' || !sessionKey) {
      return [];
    }
    return restoreQueuedDrafts(sessionKey);
  });
  // Which session the in-memory `queuedDrafts` belong to. On a session switch
  // there is one commit where `sessionKey` already points at the new session
  // while `queuedDrafts` still holds the old session's queue; the persistence
  // effect must not write across that gap.
  const queuedDraftSessionRef = useRef<string | null>(sessionKey);

  const handleBuiltInCommand = useCallback(
    (result: CommandExecutionResult) => {
      const { action, data } = result;
      switch (action) {
        case 'help':
          setCommandModalPayload({
            kind: 'help',
            data: (data || {}) as HelpCommandData,
          });
          break;

        case 'models':
          setCommandModalPayload({
            kind: 'models',
            data: (data || {}) as ModelCommandData,
          });
          break;

        case 'cost': {
          setCommandModalPayload({
            kind: 'cost',
            data: (data || {}) as CostCommandData,
          });
          break;
        }

        case 'status': {
          setCommandModalPayload({
            kind: 'status',
            data: (data || {}) as StatusCommandData,
          });
          break;
        }

        case 'memory':
          if (data.error) {
            addMessage({
              type: 'assistant',
              content: `Warning: ${data.message}`,
              timestamp: Date.now(),
            });
          } else {
            addMessage({
              type: 'assistant',
              content: `${data.message}\n\nPath: \`${data.path}\``,
              timestamp: Date.now(),
            });
            if (data.exists && onFileOpen) {
              onFileOpen(data.path);
            }
          }
          break;

        case 'config':
          onShowSettings?.();
          break;

        case 'schedule':
          // `/예약` 은 서버가 이미 걸었다. 결과를 알리고, 입력창 위 예약 목록을 다시 읽게 한다.
          addMessage({
            type: 'assistant',
            content: String(data?.message ?? ''),
            timestamp: Date.now(),
          });
          if (!data?.error) {
            notifyScheduledMessagesChanged();
          }
          break;

        default:
          console.warn('Unknown built-in command action:', action);
      }
    },
    [onFileOpen, onShowSettings, addMessage],
  );

  const closeCommandModal = useCallback(() => {
    setCommandModalPayload(null);
  }, []);

  const handleCustomCommand = useCallback(async (result: CommandExecutionResult) => {
    const { content, hasBashCommands } = result;

    if (hasBashCommands) {
      const confirmed = window.confirm(
        'This command contains bash commands that will be executed. Do you want to proceed?',
      );
      if (!confirmed) {
        addMessage({
          type: 'assistant',
          content: 'Command execution cancelled',
          timestamp: Date.now(),
        });
        return;
      }
    }

    const commandContent = content || '';
    setInput(commandContent);
    inputValueRef.current = commandContent;

    // Defer submit to next tick so the command text is reflected in UI before dispatching.
    setTimeout(() => {
      if (handleSubmitRef.current) {
        submittingCommandRef.current = true;
        void handleSubmitRef.current(createFakeSubmitEvent()).finally(() => {
          submittingCommandRef.current = false;
        });
      }
    }, 0);
  }, [addMessage]);

  const executeCommand = useCallback(
    async (command: SlashCommand, rawInput?: string, options?: { preserveInput?: boolean }) => {
      if (!command || !selectedProject) {
        return;
      }

      try {
        const effectiveInput = rawInput ?? input;
        const commandMatch = effectiveInput.match(new RegExp(`${escapeRegExp(command.name)}\\s*(.*)`));
        const args =
          commandMatch && commandMatch[1] ? commandMatch[1].trim().split(/\s+/) : [];

        // The `/api/commands/execute` context sends `projectId` now instead of
        // a folder-derived project name; the path is still included verbatim.
        const context = {
          projectPath: selectedProject.fullPath || selectedProject.path,
          projectId: selectedProject.projectId,
          sessionId: currentSessionId || selectedSession?.id || null,
          provider,
          model: currentProviderModel,
          tokenUsage: tokenBudget,
        };

        const response = await api.commands.execute({
          commandName: command.name,
          commandPath: command.path,
          args,
          context,
        });

        if (!response.ok) {
          let errorMessage = `Failed to execute command (${response.status})`;
          try {
            const errorData = await response.json();
            errorMessage = errorData?.message || errorData?.error || errorMessage;
          } catch {
            // Ignore JSON parse failures and use fallback message.
          }
          throw new Error(errorMessage);
        }

        const result = (await response.json()) as CommandExecutionResult;
        if (result.type === 'builtin') {
          handleBuiltInCommand(result);
          if (!options?.preserveInput) {
            setInput('');
            inputValueRef.current = '';
          }
        } else if (result.type === 'custom') {
          await handleCustomCommand(result);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        console.error('Error executing command:', error);
        addMessage({
          type: 'assistant',
          content: `Error executing command: ${message}`,
          timestamp: Date.now(),
        });
      }
    },
    [
      currentProviderModel,
      currentSessionId,
      handleBuiltInCommand,
      handleCustomCommand,
      input,
      provider,
      selectedProject,
      selectedSession?.id,
      addMessage,
      tokenBudget,
    ],
  );

  const showCostModal = useCallback(() => {
    executeCommand(
      {
        name: '/cost',
        description: 'Display token usage information',
        namespace: 'builtin',
        metadata: { type: 'builtin' },
      } as SlashCommand,
      '/cost',
      { preserveInput: true },
    );
  }, [executeCommand]);

  const {
    slashCommands,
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
    handleCommandInputChange,
    handleCommandMenuKeyDown,
  } = useSlashCommands({
    selectedProject,
    provider,
    input,
    setInput,
    textareaRef,
    onExecuteCommand: executeCommand,
  });

  const {
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    setCursorPosition,
    handleFileMentionsKeyDown,
  } = useFileMentions({
    selectedProject,
    input,
    setInput,
    textareaRef,
  });

  // `#` 로 다른 대화를 고르고, 사이드바에서 끌어온 대화를 받는다.
  const {
    sessionMention,
    setSessionMentionCursor,
    handleSessionMentionKeyDown,
  } = useSessionMentions({
    input,
    setInput,
    textareaRef,
    currentSessionId: selectedSession?.id || currentSessionId,
    onCaretChange: setCursorPosition,
  });

  const syncInputOverlayScroll = useCallback((target: HTMLTextAreaElement) => {
    if (!inputHighlightRef.current || !target) {
      return;
    }
    inputHighlightRef.current.scrollTop = target.scrollTop;
    inputHighlightRef.current.scrollLeft = target.scrollLeft;
  }, []);

  const resizeTextarea = useCallback((target: HTMLTextAreaElement) => {
    target.style.height = 'auto';

    // 입력창은 화면의 이만큼까지만 자란다. 상한이 없을 때는 긴 글을 쓰는 동안
    // 입력창이 대화를 통째로 덮어버려서, 무엇에 답하고 있었는지 볼 수 없었다.
    const viewportCap = Math.round(window.innerHeight * TEXTAREA_MAX_VIEWPORT_RATIO);
    const maxHeight = Math.max(TEXTAREA_MIN_MAX_HEIGHT, viewportCap);
    const contentHeight = Math.max(22, target.scrollHeight);
    const nextHeight = Math.min(contentHeight, maxHeight);

    target.style.height = `${nextHeight}px`;
    // 상한에 닿은 뒤로는 입력창 안에서 스크롤된다.
    target.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden';

    let lineHeight = textareaLineHeightRef.current;
    if (!lineHeight) {
      lineHeight = parseInt(window.getComputedStyle(target).lineHeight);
      textareaLineHeightRef.current = Number.isFinite(lineHeight) ? lineHeight : 24;
    }

    const expanded = nextHeight > (textareaLineHeightRef.current || 24) * 2;
    setIsTextareaExpanded((previous) => previous === expanded ? previous : expanded);
    lastAutosizedInputRef.current = target.value;
  }, []);

  const handleAttachmentFiles = useCallback((files: File[]) => {
    const validFiles = files.filter((file) => {
      try {
        if (!file || typeof file !== 'object') {
          console.warn('Invalid file object:', file);
          return false;
        }

        if (file.size > MAX_ATTACHMENT_SIZE) {
          const fileName = file.name || 'Unknown file';
          setFileErrors((previous) => {
            const next = new Map(previous);
            next.set(fileName, 'File too large (max 10MB)');
            return next;
          });
          return false;
        }

        return true;
      } catch (error) {
        console.error('Error validating file:', error, file);
        return false;
      }
    });

    if (validFiles.length > 0) {
      setAttachedFiles((previous) => [...previous, ...validFiles].slice(0, MAX_ATTACHMENT_COUNT));
    }
  }, []);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(event.clipboardData.items);

      items.forEach((item) => {
        if (!item.type.startsWith('image/')) {
          return;
        }
        const file = item.getAsFile();
        if (file) {
          handleAttachmentFiles([file]);
        }
      });

      if (items.length === 0 && event.clipboardData.files.length > 0) {
        const files = Array.from(event.clipboardData.files);
        const imageFiles = files.filter((file) => file.type.startsWith('image/'));
        if (imageFiles.length > 0) {
          handleAttachmentFiles(imageFiles);
        }
      }

      // 긴 글은 입력창에 풀어놓지 않고 파일로 받는다. 붙여넣은 내용은 그대로
      // 전달되지만, 화면에서는 칩 하나만 차지한다.
      const pastedText = event.clipboardData.getData('text/plain');
      if (!pastedText) {
        return;
      }

      if (!shouldConvertPasteToFile(pastedText)) {
        return;
      }

      event.preventDefault();
      const file = new File([pastedText], buildPastedFileName(pastedText), { type: 'text/plain' });
      handleAttachmentFiles([file]);
    },
    [handleAttachmentFiles],
  );

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    maxSize: MAX_ATTACHMENT_SIZE,
    maxFiles: MAX_ATTACHMENT_COUNT,
    onDrop: handleAttachmentFiles,
    noClick: true,
    noKeyboard: true,
  });

  // Snapshot of everything `chat.send` needs beyond the text itself. Built at
  // send time for immediate sends and at queue time for queued ones, so a
  // queued message keeps the provider settings it was composed under even if
  // it is later dispatched outside this composer (app-level auto-send).
  const buildSendOptions = useCallback((currentInput: string): QueuedSendOptions => {
    const getToolsSettings = () => readUserPreference(
      PROVIDER_PERMISSION_PREFERENCE_KEYS[provider],
      {
        allowedTools: [],
        disallowedTools: [],
        skipPermissions: false,
      },
    );

    const toolsSettings = getToolsSettings();

    return {
      model: currentProviderModel,
      effort: currentProviderEffort,
      // 세션이 이미 있으면 계정은 그 세션에 적힌 것으로 정해져 있다 — 새 대화를
      // 시작할 때 고른 값만 보낼 의미가 있다.
      ...(selectedSession || currentSessionId || !currentClaudeAccountId
        ? {}
        : { claudeAccountId: currentClaudeAccountId }),
      permissionMode: resolvePermissionModeForProvider(provider, permissionMode),
      toolsSettings,
      skipPermissions: toolsSettings?.skipPermissions || false,
      sessionSummary: getNotificationSessionSummary(selectedSession, currentInput),
    };
  }, [
    currentClaudeAccountId,
    currentProviderEffort,
    currentProviderModel,
    currentSessionId,
    permissionMode,
    provider,
    resolvePermissionModeForProvider,
    selectedSession,
  ]);

  const handleSubmit = useCallback(
    async (
      event: FormEvent<HTMLFormElement> | MouseEvent | TouchEvent | KeyboardEvent<HTMLTextAreaElement>,
      queuedSubmission?: QueuedDraft,
    ) => {
      event.preventDefault();
      // 보통은 ref 가 가장 최신이다 — 슬래시 명령을 펼쳐 바로 보내는 경로처럼
      // 리렌더를 기다릴 수 없는 전송이 있어서 ref 를 둔다. 다만 ref 만 비고
      // 글상자에는 글이 남는 어긋남이 생기면 전송이 통째로 조용해지므로, 그때는
      // 사용자가 보고 있는 쪽을 믿는다.
      const visibleInput = textareaRef.current?.value ?? '';
      const currentInput = queuedSubmission?.content ?? (inputValueRef.current || visibleInput);
      const currentAttachments = queuedSubmission?.attachments ?? attachedFiles;
      const previouslyUploadedAttachments = queuedSubmission?.uploadedAttachments ?? [];
      if (
        (
          !currentInput.trim()
          && currentAttachments.length === 0
          && previouslyUploadedAttachments.length === 0
        )
        || !selectedProject
      ) {
        // 보낼 것이 없어서 돌아가는 것은 정상이다(빈 상자에서의 엔터). 글이
        // 보이는데도 여기로 오면 그것은 고장이고, 화면에는 아무 흔적이 남지
        // 않으므로 콘솔에라도 남겨 둔다.
        if (visibleInput.trim() || currentAttachments.length > 0) {
          console.warn('[composer] 보낼 내용이 있는데 전송이 중단됐습니다', {
            hasProject: Boolean(selectedProject),
            refLength: inputValueRef.current.length,
            visibleLength: visibleInput.length,
          });
        }
        return;
      }

      // A turn is already in flight: stash this message instead of sending it.
      // Upload attached files now so the queued record contains durable image
      // descriptors that can be sent even if another session is open later.
      if (isLoading) {
        // A run can restart in the tiny gap between scheduling and flushing a
        // queued submission. Put the same durable draft back without uploading
        // its files again.
        if (queuedSubmission) {
          queuedDraftSessionRef.current = sessionKey;
          // 맨 앞으로 되돌린다 — 뒤에 줄 서 있는 메시지보다 먼저 보낸 것이므로.
          setQueuedDrafts((previous) => [queuedSubmission, ...previous]);
          return;
        }

        const queuedOptions = buildSendOptions(currentInput);
        const queuedSessionKey = sessionKey;
        let uploadedAttachments: unknown[] = [];
        try {
          uploadedAttachments = await uploadAttachmentFiles(currentAttachments);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('Queued file upload failed:', error);
          addMessage({
            type: 'error',
            content: `Failed to upload files: ${message}`,
            timestamp: new Date(),
          });
          return;
        }

        const durableDraft: QueuedDraft = {
          content: currentInput,
          attachments: currentAttachments,
          uploadedAttachments,
          options: queuedOptions,
        };
        if (queuedSessionKey) {
          // Write the claim ticket synchronously after upload; this closes the
          // gap before React's persistence effect runs. 덧붙이기다 — 앞서
          // 넣어둔 메시지를 밀어내지 않는다.
          appendQueuedMessage(queuedSessionKey, toStoredQueuedMessage(durableDraft));
        }

        // Recorded under the session the message was queued FOR, and before
        // the session-switch return below — the queued text must be
        // recallable even when it dispatches without this composer.
        recordSentMessage(currentInput, queuedSessionKey);

        // The server owns dispatch after persistence. If the user changed
        // sessions during upload, the durable record is already enough; do
        // not attach its UI card to the newly opened composer.
        if (queuedSessionKey && sessionKeyRef.current !== queuedSessionKey) {
          return;
        }

        queuedDraftSessionRef.current = queuedSessionKey;
        setQueuedDrafts((previous) => [...previous, durableDraft]);
        setInput('');
        inputValueRef.current = '';
        setAttachedFiles([]);
        setFileErrors(new Map());
        resetCommandMenuState();
        setIsTextareaExpanded(false);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
        if (draftScopeRef.current) {
          writeDraftText(draftScopeRef.current, '');
        }
        return;
      }

      // Intercept slash commands only when "/" is the first input character.
      // Also accept exact "help" as a convenience alias for users who expect CLI-style help.
      const commandInput = currentInput.trimEnd();
      const isHelpAlias = commandInput.trim().toLowerCase() === 'help';
      if (commandInput.startsWith('/') || isHelpAlias) {
        const firstSpace = commandInput.indexOf(' ');
        const commandName = isHelpAlias
          ? '/help'
          : firstSpace > 0 ? commandInput.slice(0, firstSpace) : commandInput;
        const matchedCommand =
          slashCommands.find((cmd: SlashCommand) => cmd.name === commandName) ||
          (commandName === '/help'
            ? ({
                name: '/help',
                description: 'Show help documentation for Claude Code',
                namespace: 'builtin',
                metadata: { type: 'builtin' },
              } as SlashCommand)
            : undefined);
        // 스킬은 실행 대상이 아니라 프롬프트에 붙는 접두어다. 아래
        // 일반 전송 경로로 흘려보내야 서버가 접두어를 떼고 모델에게 넘긴다.
        if (matchedCommand && !isPromptPrefixCommand(matchedCommand)) {
          executeCommand(matchedCommand, isHelpAlias ? '/help' : commandInput);
          recordSentMessage(currentInput);
          setInput('');
          inputValueRef.current = '';
          setAttachedFiles([]);
          setFileErrors(new Map());
          resetCommandMenuState();
          setIsTextareaExpanded(false);
          if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
          }
          return;
        }
      }

      const messageContent = currentInput;

      let uploadedAttachments = previouslyUploadedAttachments;
      if (uploadedAttachments.length === 0 && currentAttachments.length > 0) {
        try {
          uploadedAttachments = await uploadAttachmentFiles(currentAttachments);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('File upload failed:', error);
          addMessage({
            type: 'error',
            content: `Failed to upload files: ${message}`,
            timestamp: new Date(),
          });
          return;
        }
      }

      if (submitOverride) {
        try {
          await submitOverride({
            content: messageContent,
            attachments: uploadedAttachments,
            fromCommand: submittingCommandRef.current,
          });
        } catch {
          // The override reports its own failure; the draft stays for a retry.
          return;
        }
        recordSentMessage(currentInput, sessionKey);
        setInput('');
        inputValueRef.current = '';
        resetCommandMenuState();
        setAttachedFiles([]);
        setFileErrors(new Map());
        setIsTextareaExpanded(false);
        if (textareaRef.current) {
          textareaRef.current.style.height = 'auto';
        }
        if (draftScopeRef.current) {
          writeDraftText(draftScopeRef.current, '');
        }
        return;
      }

      const resolvedProjectPath = selectedProject.fullPath || selectedProject.path || '';
      const sessionSummary = getNotificationSessionSummary(selectedSession, currentInput);

      // The conversation always has a stable backend-allocated session id
      // BEFORE the first websocket send: brand-new chats allocate one here
      // via the session gateway. There is no client-visible session-id
      // handoff later — this id stays valid for the conversation's lifetime.
      let targetSessionId = selectedSession?.id || currentSessionId || null;
      if (!targetSessionId) {
        let createdSessionName = sessionSummary;
        try {
          const response = await api.providers.createSession({
            provider,
            projectPath: resolvedProjectPath,
            initialMessage: messageContent,
          });
          if (!response.ok) {
            throw new Error(`Failed to create session (${response.status})`);
          }
          const body = await response.json();
          targetSessionId = body?.data?.sessionId || null;
          // A blank server name would leave the session unlabeled, so the local
          // summary stays the fallback unless a real name comes back.
          const returnedSessionName = typeof body?.data?.sessionName === 'string'
            ? body.data.sessionName.trim()
            : '';
          if (returnedSessionName) {
            createdSessionName = returnedSessionName;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Unknown error';
          console.error('Session creation failed:', error);
          addMessage({
            type: 'error',
            content: `Failed to start a new session: ${message}`,
            timestamp: new Date(),
          });
          return;
        }

        if (!targetSessionId) {
          addMessage({
            type: 'error',
            content: 'Failed to start a new session: no session id returned.',
            timestamp: new Date(),
          });
          return;
        }

        onSessionEstablished?.(targetSessionId, {
          provider,
          project: selectedProject,
          summary: createdSessionName,
        });
      }

      const attachmentRecords = uploadedAttachments as ChatAttachment[];
      const userMessage: ChatMessage = {
        type: 'user',
        content: currentInput,
        images: attachmentRecords.filter(isImageAttachment),
        files: attachmentRecords.filter((attachment) => !isImageAttachment(attachment)),
        timestamp: new Date(),
        // Tags this echo as the replacement, so the truncation the server
        // broadcasts a moment later cuts the turns being replaced without
        // taking the message the user just sent with them.
        ...(editingAnchorId ? { replacesAnchorId: editingAnchorId } : {}),
      };

      addMessage(userMessage);
      // Mark this request as processing in the per-session activity map (the
      // single source of truth the indicator derives from). The id is always
      // concrete at this point — no pending placeholder exists anymore.
      onSessionProcessing?.(targetSessionId, {
        statusText: null,
        canInterrupt: true,
      });

      // 보낸 직후에는 무조건 바닥으로 데려간다. 위를 보던 중이었어도, 방금
      // 내가 던진 질문의 답이 어디에 그려지는지는 봐야 한다.
      setIsUserScrolledUp(false);
      // 한 번만 부르면 아직 새 메시지가 그려지기 전이라 헛돈다. 다음 페인트와
      // 그 뒤 한 번 더 — 그 사이 스트리밍이 시작되면 ResizeObserver 가 이어받는다.
      requestAnimationFrame(() => {
        scrollToBottom();
        requestAnimationFrame(() => scrollToBottom());
      });
      setTimeout(() => scrollToBottom(), 120);

      // One message shape for every provider. The backend resolves the
      // provider, project path, and provider-native resume id from the
      // session row; `options` only carries composer-level preferences.
      sendMessage({
        // Replacing an already-sent message is its own frame: it changes the
        // shape of the conversation, so it gets validated separately and can
        // report why it was refused.
        type: editingAnchorId ? 'chat.edit-send' : 'chat.send',
        sessionId: targetSessionId,
        ...(editingAnchorId ? { anchorId: editingAnchorId } : {}),
        content: messageContent,
        options: {
          ...(queuedSubmission?.options ?? buildSendOptions(messageContent)),
          attachments: uploadedAttachments,
        },
      });
      setEditingAnchorId(null);
      setEditingMode('edit');

      // Recorded under the (possibly just-allocated) session id, so the first
      // message of a new chat lands in the history of the session the user is
      // navigated to. Queued drafts were recorded when they were queued; the
      // consecutive-duplicate check keeps this second call a no-op.
      recordSentMessage(currentInput, targetSessionId);
      setInput('');
      inputValueRef.current = '';
      resetCommandMenuState();
      setAttachedFiles([]);
      setFileErrors(new Map());
      setIsTextareaExpanded(false);

      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }

      if (draftScopeRef.current) {
        writeDraftText(draftScopeRef.current, '');
      }
    },
    [
      selectedSession,
      attachedFiles,
      buildSendOptions,
      currentSessionId,
      editingAnchorId,
      executeCommand,
      isLoading,
      onSessionProcessing,
      onSessionEstablished,
      provider,
      recordSentMessage,
      resetCommandMenuState,
      scrollToBottom,
      selectedProject,
      sendMessage,
      sessionKey,
      addMessage,
      setIsUserScrolledUp,
      slashCommands,
      submitOverride,
    ],
  );

  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  }, [handleSubmit]);

  // The VPS dispatcher owns sending. While cards are visible, periodically
  // reconcile only their removal so the UI notices what the server has claimed.
  //
  // 서버는 앞선 턴이 끝나는 바로 그 순간 다음 대기 글을 꺼내 보낸다. 5초 주기만
  // 기다리면 이미 보낸 글의 카드가 "완료되면 전송됩니다"로 몇 초씩 남아 헷갈린다.
  // 그래서 턴이 끝나거나 새로 시작될 때(isLoading 이 바뀔 때) 곧바로, 그리고 서버가
  // 꺼내 갈 틈을 두고 몇 번 더 확인한다. 주기 확인은 놓친 경우를 위한 안전망이다.
  const hasQueuedDrafts = queuedDrafts.length > 0;
  const queuedDraftCountRef = useRef(queuedDrafts.length);
  queuedDraftCountRef.current = queuedDrafts.length;
  const reconcileQueuedDrafts = useCallback(async (isCancelled: () => boolean) => {
    if (!sessionKey) {
      return;
    }
    await hydrateChatDrafts();
    if (isCancelled()) {
      return;
    }

    const pending = readQueuedMessages(sessionKey);
    if (pending.length >= queuedDraftCountRef.current) {
      return;
    }

    // 서버는 큐를 앞에서부터 꺼내간다. 줄어든 만큼을 앞에서 덜어내면 남은
    // 카드들이 브라우저 File 객체를 그대로 유지한 채 순서도 지킨다.
    queuedDraftSessionRef.current = sessionKey;
    setQueuedDrafts((previous) => previous.slice(Math.max(0, previous.length - pending.length)));
  }, [sessionKey]);

  useEffect(() => {
    if (!sessionKey || !hasQueuedDrafts) {
      return;
    }
    let cancelled = false;
    const timer = setInterval(() => void reconcileQueuedDrafts(() => cancelled), 5_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hasQueuedDrafts, reconcileQueuedDrafts, sessionKey]);

  const previousIsLoadingRef = useRef(isLoading);
  useEffect(() => {
    const changed = previousIsLoadingRef.current !== isLoading;
    previousIsLoadingRef.current = isLoading;
    if (!changed || !sessionKey || queuedDraftCountRef.current === 0) {
      return;
    }
    let cancelled = false;
    const timers = QUEUE_SETTLE_RECHECK_DELAYS_MS.map((delay) => setTimeout(
      () => void reconcileQueuedDrafts(() => cancelled),
      delay,
    ));
    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [isLoading, reconcileQueuedDrafts, sessionKey]);

  /** 대기 중인 한 건을 입력창으로 되가져온다. 큐에서는 빠진다. */
  const editQueuedDraft = useCallback((index: number) => {
    const target = queuedDrafts[index];
    if (!target) {
      return;
    }

    setQueuedDrafts((previous) => previous.filter((_, position) => position !== index));
    setInput(target.content);
    inputValueRef.current = target.content;
    setAttachedFiles(target.attachments);
    textareaRef.current?.focus();
  }, [queuedDrafts, setInput]);

  const deleteQueuedDraft = useCallback((index: number) => {
    setQueuedDrafts((previous) => previous.filter((_, position) => position !== index));
  }, []);

  // 이 탭이 실행 중인 턴에 끼워 넣었지만 에이전트가 아직 읽지 않은 글. 메아리가 대화에
  // 닿을 때까지 카드로 보이고, 거절되거나 읽히지 않은 채 턴이 끝나면 대기열 맨 앞으로 돌아간다.
  const [pendingSteers, setPendingSteers] = useState<PendingSteer[]>([]);
  // 실시간 처리기는 렌더 사이에 결과를 알린다(받음 직후 거절 등). 그래서 최신 목록을
  // ref 로도 들고, 바꿀 때는 언제나 `updatePendingSteers` 로 둘을 함께 바꾼다.
  const pendingSteersRef = useRef(pendingSteers);
  const updatePendingSteers = useCallback((update: (current: PendingSteer[]) => PendingSteer[]) => {
    const next = update(pendingSteersRef.current);
    pendingSteersRef.current = next;
    setPendingSteers(next);
  }, []);

  /** 끼워 넣지 못한 글을 그 세션의 대기열 맨 앞으로 되돌린다. 보통 대기열 경로와 같다. */
  const returnSteerToQueue = useCallback((steer: PendingSteer) => {
    if (sessionKeyRef.current === steer.sessionKey) {
      queuedDraftSessionRef.current = steer.sessionKey;
      setQueuedDrafts((previous) => [steer.draft, ...previous]);
      return;
    }
    // 다른 세션을 보는 중이면 저장된 대기열에 직접 넣는다. 서버 디스패처가 거기서 꺼낸다.
    writeQueuedMessages(steer.sessionKey, [
      toStoredQueuedMessage(steer.draft),
      ...readQueuedMessages(steer.sessionKey),
    ]);
  }, []);

  const canSteerQueuedDrafts = supportsSteering && isLoading && Boolean(sessionKey) && !submitOverride;

  /**
   * 대기 중인 한 건을 지금 돌고 있는 턴에 끼워 넣는다(`chat.steer`). 대기열에서 빠지고,
   * 에이전트가 다음 도구 호출 때 읽을 때까지 카드로 남는다. 첨부는 대기열에 넣을 때 이미 올렸다.
   */
  const steerQueuedDraft = useCallback((index: number) => {
    const target = queuedDrafts[index];
    if (!target || !sessionKey || !canSteerQueuedDrafts || !isSteerableQueuedDraft(target)) {
      return;
    }
    const messageId = createSteerMessageId();
    queuedDraftSessionRef.current = sessionKey;
    setQueuedDrafts((previous) => previous.filter((_, position) => position !== index));
    updatePendingSteers((current) => [...current, {
      messageId,
      sessionKey,
      draft: target,
      status: 'sending',
    }]);
    const sent = sendMessage({
      type: 'chat.steer',
      sessionId: sessionKey,
      messageId,
      content: target.content,
      options: { attachments: target.uploadedAttachments ?? [] },
    });
    if (!sent) {
      // 소켓이 닫혀 있어 나가지 못했다. 그대로 대기열로 되돌린다.
      updatePendingSteers((current) => current.filter((steer) => steer.messageId !== messageId));
      setQueuedDrafts((previous) => [target, ...previous]);
    }
  }, [canSteerQueuedDrafts, queuedDrafts, sendMessage, sessionKey, updatePendingSteers]);

  /**
   * 끼워 넣은 글의 결과를 실시간 처리기에서 받아 정리한다. ChatInterface 가 실시간 처리기에 넘긴다.
   */
  const handleSteerOutcome = useCallback(
    (_sessionId: string, messageId: string, outcome: SteerOutcome) => {
      if (outcome === 'delivered') {
        if (pendingSteersRef.current.some((steer) => isEchoOfSteer(messageId, steer.messageId))) {
          updatePendingSteers((current) => current.filter((steer) => !isEchoOfSteer(messageId, steer.messageId)));
        }
        return;
      }

      const steer = pendingSteersRef.current.find((candidate) => candidate.messageId === messageId);
      if (!steer) {
        return;
      }
      if (outcome === 'accepted') {
        // 이미 다른 세션을 보고 있으면 지켜볼 수 없으니 걷는다. 글은 실행이 받았다.
        if (steer.sessionKey !== sessionKeyRef.current) {
          updatePendingSteers((current) => current.filter((candidate) => candidate.messageId !== messageId));
          return;
        }
        updatePendingSteers((current) => current.map((candidate) => (
          candidate.messageId === messageId ? { ...candidate, status: 'accepted' } : candidate
        )));
        return;
      }

      // 거절: 받을 턴이 이미 없었다. 다음 턴으로 나가도록 대기열 맨 앞으로 돌린다.
      updatePendingSteers((current) => current.filter((candidate) => candidate.messageId !== messageId));
      returnSteerToQueue(steer);
    },
    [returnSteerToQueue, updatePendingSteers],
  );

  // 서버가 받았지만 에이전트가 읽지 않은 채 턴이 끝났다(중지·실패 등). 서버는 읽지 않은
  // 글이 있으면 다음 턴을 기다린 뒤에야 끝을 알리므로, 여기까지 남았다면 전달되지 않은 것이다.
  // 사라지지 않게 대기열 맨 앞으로 되돌린다.
  const wasLoadingForSteerRef = useRef(isLoading);
  // 사용자가 중지를 누른 세션. 그 턴이 끝날 때 읽히지 않은 글을 입력창으로 돌린다.
  const abortRequestedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const wasLoading = wasLoadingForSteerRef.current;
    wasLoadingForSteerRef.current = isLoading;
    if (!wasLoading || isLoading || !sessionKey) {
      return;
    }
    // 중지 표시는 이 턴 하나에만 쓴다. 읽히지 않은 글이 없어도 여기서 지워 다음 턴에 남지 않게 한다.
    const wasAborted = abortRequestedSessionRef.current === sessionKey;
    abortRequestedSessionRef.current = null;
    const unread = pendingSteersRef.current.filter(
      (steer) => steer.sessionKey === sessionKey && steer.status === 'accepted',
    );
    if (unread.length === 0) {
      return;
    }
    updatePendingSteers((current) => current.filter((steer) => !unread.includes(steer)));
    // 사용자가 중지했으면 대기열에 넣지 않는다. 대기열은 서버가 곧바로 보내므로, 멈추라고 한
    // 직후에 글이 나가 버린다. 입력창으로 돌려 두고 다시 보낼지는 사용자가 정한다.
    if (wasAborted) {
      const restoredText = unread.map((steer) => steer.draft.content).filter(Boolean).join('\n\n');
      if (restoredText) {
        const base = inputValueRef.current.trim();
        const next = base ? `${base}\n\n${restoredText}` : restoredText;
        setInput(next);
        inputValueRef.current = next;
      }
      const files = unread.flatMap((steer) => steer.draft.attachments);
      if (files.length > 0) {
        setAttachedFiles((previous) => [...previous, ...files]);
      }
      return;
    }
    queuedDraftSessionRef.current = sessionKey;
    setQueuedDrafts((previous) => [...unread.map((steer) => steer.draft), ...previous]);
  }, [isLoading, sessionKey, setInput, updatePendingSteers]);

  // 카드는 글을 넣은 세션의 것이다. 다른 세션으로 가면 서버가 받은 것은 걷는다(글은 이미
  // 실행의 몫이다). 아직 답을 기다리는 것은 남겨, 거절되면 그 세션의 대기열로 돌려보낸다.
  useEffect(() => {
    const isStale = (steer: PendingSteer) => steer.sessionKey !== sessionKey && steer.status === 'accepted';
    if (pendingSteersRef.current.some(isStale)) {
      updatePendingSteers((current) => current.filter((steer) => !isStale(steer)));
    }
  }, [sessionKey, updatePendingSteers]);

  const visiblePendingSteers = useMemo(
    () => pendingSteers.filter((steer) => steer.sessionKey === sessionKey),
    [pendingSteers, sessionKey],
  );

  // A voice transcript either fills the input (to edit before sending) or, when the
  // user tapped "stop and send", is submitted straight away. Mirror the value into
  // inputValueRef synchronously so handleSubmit reads the new text, not the stale state.
  const handleVoiceTranscript = useCallback((text: string, send?: boolean) => {
    const base = inputValueRef.current.trim();
    const next = base ? `${base} ${text}` : text;
    setInput(next);
    inputValueRef.current = next;
    if (send) handleSubmitRef.current?.(createFakeSubmitEvent());
  }, [setInput]);

  useEffect(() => {
    inputValueRef.current = input;
  }, [input]);

  // Swap in the open scope's draft, and pick up one that arrives from another
  // device with the hydrated drafts.
  //
  // The subscription is the delicate half. Every draft write in the tab, in
  // any conversation, reaches every composer, so each one has to ignore
  // scopes other than its own — and a restore rewrites the controlled
  // textarea's value.
  // Doing that to someone who is mid-word puts the box back a keystroke, and
  // on an IME (한글) it tears the composition apart: the browser keeps
  // reporting `isComposing`, so `handleKeyDown` swallows every Enter after
  // that and the message never sends. The box still shows the text, which is
  // exactly what the bug looked like.
  //
  // So an external notification only restores a composer nobody is typing
  // into. A scope change still restores unconditionally — that is a different
  // conversation's text and has to be swapped in.
  useEffect(() => {
    if (!draftScope) {
      return;
    }

    const restoreDraft = () => {
      const savedInput = readDraftText(draftScope);
      // updater 는 순수해야 한다. 여기서 `inputValueRef` 를 함께 쓰던 때가
      // 있었는데, React 는 bailout 을 판정하려고 updater 를 미리 한 번 더
      // 돌리고 버려지는 렌더에서도 돌린다. 그 호출마다 ref 가 그 시점의 옛
      // 값으로 덮였고, 화면에는 글이 그대로 보이는 채 ref 만 비었다.
      //
      // `handleSubmit` 은 보낼 내용을 ref 에서 읽는다. 그래서 그 어긋남은
      // 엔터와 보내기 버튼이 **함께** 죽는 것으로 나타났다 — 눌러도 아무 일도
      // 일어나지 않고, 글은 그대로 남는다. ref 는 아래 effect 가 커밋 뒤에
      // 맞춰 주므로 여기서 손댈 이유가 없다.
      setInputState((previous) => (
        previous.scope === draftScope && previous.value === savedInput
          ? previous
          : { scope: draftScope, value: savedInput }
      ));
    };

    restoreDraft();

    return subscribeToChatDrafts((changedScope) => {
      // 남의 대화에서 난 변경은 이 입력창과 아무 상관이 없다. 룸이 한 차례 돌
      // 때마다 참가자 대기 목록이 갱신되는데, 그때마다 여기까지 깨어나 제 글을
      // 저장본으로 되돌리던 것이 "엔터도 보내기 버튼도 안 먹는" 증상의 뿌리였다.
      // `null` 은 로그아웃으로 전부 비워진 경우라 받아들인다.
      if (changedScope !== null && changedScope !== draftScope) {
        return;
      }
      const textarea = textareaRef.current;
      const isBeingTypedInto =
        composingRef.current
        || (textarea !== null && textarea === textarea.ownerDocument.activeElement);
      if (isBeingTypedInto) {
        return;
      }
      restoreDraft();
    });
  }, [draftScope]);

  // Only persist text that was typed for the scope it is about to be written
  // to; see the inputState declaration for why the scope travels with the text.
  useEffect(() => {
    if (!draftScope || inputState.scope !== draftScope) {
      return;
    }
    writeDraftText(draftScope, inputState.value);
  }, [inputState, draftScope]);

  // Persist the queue under its session's key. Must be defined BEFORE the swap
  // effect below: on a session switch there is one commit where `sessionKey`
  // already points at the new session while `queuedDrafts` (and the owner ref)
  // still describe the old one — the ref mismatch makes this effect skip that
  // commit instead of writing/clearing across sessions.
  useEffect(() => {
    if (!sessionKey || queuedDraftSessionRef.current !== sessionKey) {
      return;
    }
    writeQueuedMessages(
      sessionKey,
      queuedDrafts.filter(isSendableQueuedDraft).map(toStoredQueuedMessage),
    );
  }, [queuedDrafts, sessionKey]);

  // Switching sessions swaps in that session's queue. Browser File objects are
  // local to the mounted composer, while their already-uploaded descriptors
  // restore from storage and remain sendable.
  useEffect(() => {
    queuedDraftSessionRef.current = sessionKey;
    if (!sessionKey) {
      setQueuedDrafts([]);
      return;
    }
    setQueuedDrafts(restoreQueuedDrafts(sessionKey));
  }, [sessionKey]);

  useEffect(() => {
    if (!textareaRef.current) {
      return;
    }
    if (lastAutosizedInputRef.current === input) {
      return;
    }
    // Re-run for restored drafts and programmatic input changes. User typing is
    // already resized in onInput, so this avoids doing the same forced layout twice.
    resizeTextarea(textareaRef.current);
  }, [input, resizeTextarea]);

  // 폭이 바뀌면 줄바꿈이 달라지고, 가려진 동안(폭 0)에는 높이를 잴 수 없다. 오른쪽
  // 패널을 열거나 끌거나, 가렸던 대화가 다시 나타날 때 높이를 새로 잰다.
  const hasSelectedProject = Boolean(selectedProject);
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === 'undefined') {
      return;
    }
    let measuredWidth = textarea.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = textarea.clientWidth;
      if (width === measuredWidth) return;
      measuredWidth = width;
      if (width > 0 && textarea.value.trim()) resizeTextarea(textarea);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [hasSelectedProject, resizeTextarea]);

  useEffect(() => {
    if (!textareaRef.current || input.trim()) {
      return;
    }
    textareaRef.current.style.height = 'auto';
    setIsTextareaExpanded(false);
  }, [input]);

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const newValue = event.target.value;
      const cursorPos = event.target.selectionStart;

      setInput(newValue);
      inputValueRef.current = newValue;
      setCursorPosition(cursorPos);
      setSessionMentionCursor(cursorPos);

      if (!newValue.trim()) {
        event.target.style.height = 'auto';
        setIsTextareaExpanded(false);
        resetCommandMenuState();
        return;
      }

      handleCommandInputChange(newValue, cursorPos);
    },
    [handleCommandInputChange, resetCommandMenuState, setCursorPosition, setSessionMentionCursor],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (handleCommandMenuKeyDown(event)) {
        return;
      }

      if (handleSessionMentionKeyDown(event)) {
        return;
      }

      if (handleFileMentionsKeyDown(event)) {
        return;
      }

      if (handleHistoryKeyDown(event)) {
        return;
      }

      if (event.key === 'Tab' && !showFileDropdown && !showCommandMenu) {
        event.preventDefault();
        cyclePermissionMode();
        return;
      }

      if (event.key === 'Enter') {
        if (event.nativeEvent.isComposing) {
          return;
        }

        if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
          event.preventDefault();
          handleSubmit(event);
        } else if (!event.shiftKey && !event.ctrlKey && !event.metaKey && !sendByCtrlEnter) {
          event.preventDefault();
          handleSubmit(event);
        }
      }
    },
    [
      cyclePermissionMode,
      handleCommandMenuKeyDown,
      handleFileMentionsKeyDown,
      handleHistoryKeyDown,
      handleSessionMentionKeyDown,
      handleSubmit,
      sendByCtrlEnter,
      showCommandMenu,
      showFileDropdown,
    ],
  );

  const handleTextareaClick = useCallback(
    (event: MouseEvent<HTMLTextAreaElement>) => {
      setCursorPosition(event.currentTarget.selectionStart);
      setSessionMentionCursor(event.currentTarget.selectionStart);
    },
    [setCursorPosition, setSessionMentionCursor],
  );

  const handleTextareaInput = useCallback(
    (event: FormEvent<HTMLTextAreaElement>) => {
      const target = event.currentTarget;
      resizeTextarea(target);
      setCursorPosition(target.selectionStart);
      setSessionMentionCursor(target.selectionStart);
      syncInputOverlayScroll(target);
    },
    [resizeTextarea, setCursorPosition, setSessionMentionCursor, syncInputOverlayScroll],
  );

  const handleClearInput = useCallback(() => {
    setInput('');
    inputValueRef.current = '';
    resetCommandMenuState();
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.focus();
    }
    setIsTextareaExpanded(false);
  }, [resetCommandMenuState]);

  const handleAbortSession = useCallback(() => {
    if (!canAbortSession) {
      return;
    }

    const targetSessionId = selectedSession?.id || currentSessionId || null;
    if (!targetSessionId) {
      console.warn('Abort requested but no session ID is available.');
      return;
    }

    // The backend resolves the provider from the session row, so no provider
    // field is needed here.
    abortRequestedSessionRef.current = sessionKeyRef.current;
    sendMessage({
      type: 'chat.abort',
      sessionId: targetSessionId,
    });
  }, [canAbortSession, currentSessionId, selectedSession?.id, sendMessage]);

  const handleGrantToolPermission = useCallback(
    (suggestion: { entry: string; toolName: string }) => {
      if (!suggestion || provider !== 'claude') {
        return { success: false };
      }
      return grantClaudeToolPermission(suggestion.entry);
    },
    [provider],
  );

  const handlePermissionDecision = useCallback(
    (
      requestIds: string | string[],
      decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
    ) => {
      const ids = Array.isArray(requestIds) ? requestIds : [requestIds];
      const validIds = ids.filter(Boolean);
      if (validIds.length === 0) {
        return;
      }

      // 연결이 끊겨 보내지 못한 답은 창을 닫지 않고 남겨 두어 다시 누를 수 있게 한다.
      const sentIds = validIds.filter((requestId) => (
        sendMessage({
          type: 'chat.permission-response',
          requestId,
          allow: Boolean(decision?.allow),
          updatedInput: decision?.updatedInput,
          message: decision?.message,
          rememberEntry: decision?.rememberEntry,
        })
      ));

      setPendingPermissionRequests((previous) =>
        previous.filter((request) => !sentIds.includes(request.requestId)),
      );
    },
    [sendMessage, setPendingPermissionRequests],
  );

  const [isInputFocused, setIsInputFocused] = useState(false);

  const handleInputFocusChange = useCallback(
    (focused: boolean) => {
      setIsInputFocused(focused);
    },
    [],
  );

  /**
   * Brackets an IME composition so a draft restore cannot land inside one.
   *
   * `compositionend` fires before the `keydown` that committed it, so the flag
   * is already down by the time an Enter that ends composition reaches
   * `handleKeyDown` — the Enter that commits a 한글 syllable still only
   * commits, because that event carries `isComposing` itself.
   */
  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false;
  }, []);

  /** Loads an already-sent message back into the composer to be replaced. */
  const beginEditMessage = useCallback((message: ChatMessage) => {
    if (!message.transcriptAnchorId) return;
    setEditingMode('edit');
    setEditingAnchorId(message.transcriptAnchorId);
    setInput(message.content || '');
    inputValueRef.current = message.content || '';
    textareaRef.current?.focus();
  }, [setInput]);

  /**
   * Arms a cut at an already-sent turn: it and everything after it leave the
   * conversation when the next message is sent.
   *
   * The composer is left empty on purpose. A cut is not a rewrite — the user
   * picked a point to go back to, and what they say from there is new.
   *
   * It cannot take effect any sooner than that send: providers rejoin a
   * conversation partway only as part of a run, so there is nothing to apply a
   * cut to until the next turn starts.
   */
  const beginCutFromAnchor = useCallback((anchorId: string) => {
    if (!anchorId) return;
    setEditingMode('cut');
    setEditingAnchorId(anchorId);
    setInput('');
    inputValueRef.current = '';
    textareaRef.current?.focus();
  }, [setInput]);

  /** 쓰던 글은 그대로 두고 되돌릴 자리만 건다. 다른 대화로 옮긴 글을 여기서 뺄 때 쓴다. */
  const armCut = useCallback((anchorId: string) => {
    setEditingMode('cut');
    setEditingAnchorId(anchorId);
  }, []);

  // 되돌릴 자리는 그 대화의 것이다. 대화를 옮긴 뒤에도 남으면 다음 대화의 첫 전송이
  // 거기 없는 메시지의 편집이 되어 서버가 거절한다.
  useEffect(() => {
    setEditingAnchorId(null);
    setEditingMode('edit');
  }, [sessionKey]);

  const cancelEditMessage = useCallback(() => {
    setEditingAnchorId(null);
    setEditingMode('edit');
    // 되돌리기만 거두는 것이면 입력창의 글은 새로 쓴 것이니 남긴다.
    if (editingMode === 'cut') return;
    // 저장된 초안도 여기서 바로 비운다. 인용을 새 세션으로 가져가며 편집을
    // 끝내면 곧바로 스코프가 바뀌는데, `setInput` 의 상태 기록이 저장되기 전에
    // 바뀌어 버리면 고치던 글이 이 세션의 초안으로 남아 돌아왔을 때 다시 뜬다.
    if (draftScopeRef.current) {
      writeDraftText(draftScopeRef.current, '');
    }
    setInput('');
    inputValueRef.current = '';
  }, [editingMode, setInput]);

  return {
    input,
    setInput,
    editingAnchorId,
    editingMode,
    beginEditMessage,
    beginCutFromAnchor,
    armCut,
    cancelEditMessage,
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
    filteredFiles: filteredFiles as MentionableFile[],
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
    openAttachmentPicker: open,
    handleSubmit,
    queuedDrafts,
    editQueuedDraft,
    deleteQueuedDraft,
    canSteerQueuedDrafts,
    steerQueuedDraft,
    pendingSteers: visiblePendingSteers,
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
  };
}
