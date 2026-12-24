import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  RefObject,
  TouchEvent,
} from 'react';
import { PaperclipIcon, SparklesIcon, SquareSlashIcon, XIcon, Loader2, ArrowUpIcon, PencilIcon, ScissorsIcon } from 'lucide-react';

import { useVoiceInput } from '@/modules/chat/hooks/useVoiceInput';
import { useVoiceAvailable } from '@/modules/chat/hooks/useVoiceAvailable';
import { MCP_ELICITATION_TOOL_NAME } from '@/shared/constants';
import type { CommandMenuKind, PendingSteer, QueuedDraft, ScheduledMessage, SlashCommand,SessionActivity,PendingPermissionRequest,PermissionMode,ProviderModelOption } from '@/shared/types';
import { cn } from '@/shared/utils';
import {
  PromptInput,
  PromptInputHeader,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
  PromptInputSubmit,
} from '@/modules/chat/composer/PromptInput';
import CommandMenu from '@/modules/chat/composer/CommandMenu';
import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import ComposerAttachment from '@/modules/chat/composer/ComposerAttachment';
import VoiceInputButton from '@/modules/chat/composer/VoiceInputButton';
import PermissionRequestsBanner from '@/modules/chat/composer/PermissionRequestsBanner';
import TokenUsageSummary from '@/modules/chat/composer/TokenUsageSummary';
import QueuedMessageCard from '@/modules/chat/composer/QueuedMessageCard';
import SteeredMessageCard from '@/modules/chat/composer/SteeredMessageCard';
import { ScheduleMessagePopover } from '@/modules/chat/composer/ScheduleMessagePopover';
import SessionMentionDropdown from '@/modules/chat/composer/SessionMentionDropdown';
import type { SessionMentionController } from '@/modules/chat/hooks/useSessionMentions';
import {
  ScheduledMessagesPanel,
  ScheduledMessagesTrigger,
  hasVisibleSchedules,
} from '@/modules/chat/composer/ScheduledMessageList';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import ComposerPermissionMenu from '@/modules/chat/composer/ComposerPermissionMenu';

type MentionableFile = {
  name: string;
  path: string;
};

type ChatComposerProps = {
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
  ) => void;
  handleGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  activity: SessionActivity | null;
  isLoading: boolean;
  onAbortSession: () => void;
  // The model, permission and schedule controls are optional as groups: the
  // rooms module sets these per participant elsewhere and has no schedule, so
  // it leaves them out and the footer drops the matching menu.
  permissionMode?: PermissionMode;
  availablePermissionModes?: PermissionMode[];
  onSelectPermissionMode?: (mode: PermissionMode) => void;
  providerLabel?: string;
  effort?: string;
  availableEffortOptions?: NonNullable<ProviderModelOption['effort']>['values'];
  onSelectEffort?: (effort: string) => void;
  model?: string;
  availableModelOptions?: ProviderModelOption[];
  onSelectModel?: (model: string) => void;
  modelsLoading?: boolean;
  tokenBudget: Record<string, unknown> | null;
  onShowTokenUsage: () => void;
  /** 열린 메뉴가 보이는 종류. 빈 목록의 안내 글을 고른다. */
  commandMenuKind: CommandMenuKind;
  /** CLI 가 스킬 목록을 아직 답하지 않았는지. */
  isLoadingSkills: boolean;
  onToggleCommandMenu: (kind: CommandMenuKind) => void;
  hasInput: boolean;
  onClearInput: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>) => void;
  isDragActive: boolean;
  queuedDrafts: QueuedDraft[];
  /** Set while the composer is replacing an already-sent message. */
  isEditingSentMessage: boolean;
  /** Whether that replacement is a rewrite of the turn or a cut back to it. */
  editingMode?: 'edit' | 'cut';
  onCancelEditMessage: () => void;
  /** Messages waiting to be sent to this session later. */
  scheduledMessages?: ScheduledMessage[];
  onScheduleMessage?: (scheduledFor: Date, targetSessionId?: string | null) => void;
  /** 지금 대화. 주면 예약 버튼에서 다른 대화로 보내기를 고를 수 있다. 룸은 주지 않는다. */
  scheduleSourceSessionId?: string | null;
  onCancelScheduledMessage?: (id: string) => void;
  /** Extra notice drawn right above the input, after any queued drafts. */
  aboveInput?: ReactNode;
  /** Suggestion list anchored to the input, like the file dropdown; position it `absolute bottom-full`. */
  inputPopover?: ReactNode;
  /** `#` 로 다른 대화를 고르는 목록과, 사이드바에서 끌어온 대화를 받는 처리. */
  sessionMention?: SessionMentionController;
  onEditQueuedDraft: (index: number) => void;
  onDeleteQueuedDraft: (index: number) => void;
  /** 대기 글을 돌고 있는 턴에 끼워 넣을 수 있는지(턴이 돌고 있고 프로바이더가 지원). */
  canSteerQueuedDrafts?: boolean;
  onSteerQueuedDraft?: (index: number) => void;
  /** 끼워 넣었지만 에이전트가 아직 읽지 않은 글. */
  pendingSteers?: PendingSteer[];
  attachedFiles: File[];
  onRemoveAttachment: (index: number) => void;
  fileErrors: Map<string, string>;
  showFileDropdown: boolean;
  filteredFiles: MentionableFile[];
  selectedFileIndex: number;
  onSelectFile: (file: MentionableFile) => void;
  filteredCommands: SlashCommand[];
  selectedCommandIndex: number;
  onCommandSelect: (command: SlashCommand, index: number, isHover: boolean) => void;
  onCloseCommandMenu: () => void;
  isCommandMenuOpen: boolean;
  frequentCommands: SlashCommand[];
  getRootProps: (...args: unknown[]) => Record<string, unknown>;
  getInputProps: (...args: unknown[]) => Record<string, unknown>;
  openAttachmentPicker: () => void;
  inputHighlightRef: RefObject<HTMLDivElement>;
  renderInputWithMentions: (text: string) => ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement>;
  input: string;
  onVoiceTranscript?: (text: string, send?: boolean) => void;
  onInputChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onTextareaClick: (event: MouseEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onTextareaPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onTextareaScrollSync: (target: HTMLTextAreaElement) => void;
  onTextareaInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  isInputFocused?: boolean;
  onInputFocusChange?: (focused: boolean) => void;
  /** Brackets an IME composition so a draft restore cannot land inside one. */
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
  placeholder: string;
  isTextareaExpanded: boolean;
  sendByCtrlEnter?: boolean;
};

/**
 * Rendered by chat's ChatInterface as the whole input area: textarea, pending
 * attachments, queued message, permission banner, voice input and the
 * model/permission popovers that drive the next turn. The rooms module renders
 * it too, so a team room types, attaches and sends exactly like a chat.
 */
export default function ChatComposer({
  pendingPermissionRequests,
  handlePermissionDecision,
  handleGrantToolPermission,
  activity,
  isLoading,
  onAbortSession,
  permissionMode,
  availablePermissionModes,
  onSelectPermissionMode,
  providerLabel,
  effort,
  availableEffortOptions,
  onSelectEffort,
  model,
  availableModelOptions,
  onSelectModel,
  modelsLoading,
  tokenBudget,
  onShowTokenUsage,
  commandMenuKind,
  isLoadingSkills,
  onToggleCommandMenu,
  hasInput,
  onClearInput,
  onSubmit,
  isDragActive,
  queuedDrafts,
  isEditingSentMessage,
  editingMode = 'edit',
  onCancelEditMessage,
  scheduledMessages,
  onScheduleMessage,
  scheduleSourceSessionId,
  onCancelScheduledMessage,
  onEditQueuedDraft,
  onDeleteQueuedDraft,
  canSteerQueuedDrafts = false,
  onSteerQueuedDraft,
  pendingSteers = [],
  attachedFiles,
  onRemoveAttachment,
  fileErrors,
  showFileDropdown,
  filteredFiles,
  selectedFileIndex,
  onSelectFile,
  filteredCommands,
  selectedCommandIndex,
  onCommandSelect,
  onCloseCommandMenu,
  isCommandMenuOpen,
  frequentCommands,
  getRootProps,
  getInputProps,
  openAttachmentPicker,
  inputHighlightRef,
  renderInputWithMentions,
  textareaRef,
  input,
  onVoiceTranscript,
  onInputChange,
  onTextareaClick,
  onTextareaKeyDown,
  onTextareaPaste,
  onTextareaScrollSync,
  onTextareaInput,
  isInputFocused = false,
  onInputFocusChange,
  onCompositionStart,
  onCompositionEnd,
  placeholder,
  isTextareaExpanded,
  sendByCtrlEnter,
  aboveInput,
  inputPopover,
  sessionMention,
}: ChatComposerProps) {
  const { t } = useTranslation('chat');
  const fileDropdownRef = useRef<HTMLDivElement | null>(null);
  const selectedFileRef = useRef<HTMLDivElement | null>(null);
  // 예약 창. 도구줄의 버튼으로 열고, 창과 버튼 밖을 누르거나 Esc 를 누르면 닫는다.
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const scheduleTriggerRef = useRef<HTMLButtonElement | null>(null);
  const schedulePanelRef = useRef<HTMLDivElement | null>(null);
  const showSchedules = Boolean(scheduledMessages && onCancelScheduledMessage && hasVisibleSchedules(scheduledMessages));
  const schedulePanelOpen = scheduleOpen && showSchedules;
  useEffect(() => {
    if (!schedulePanelOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (schedulePanelRef.current?.contains(target) || scheduleTriggerRef.current?.contains(target)) return;
      setScheduleOpen(false);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setScheduleOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [schedulePanelOpen]);
  const commandMenuPosition = useMemo(() => {
    if (!isCommandMenuOpen) {
      return { top: 0, left: 16, bottom: 90 };
    }
    const textareaRect = textareaRef.current?.getBoundingClientRect();
    return {
      top: textareaRect ? Math.max(16, textareaRect.top - 316) : 0,
      left: textareaRect ? textareaRect.left : 16,
      bottom: textareaRect ? window.innerHeight - textareaRect.top + 8 : 90,
    };
  }, [isCommandMenuOpen, textareaRef]);

  useEffect(() => {
    const dropdown = fileDropdownRef.current;
    const selectedFile = selectedFileRef.current;
    if (!showFileDropdown || !dropdown || !selectedFile) {
      return;
    }

    const itemTop = selectedFile.offsetTop;
    const itemBottom = itemTop + selectedFile.offsetHeight;
    const visibleTop = dropdown.scrollTop;
    const visibleBottom = visibleTop + dropdown.clientHeight;

    if (itemTop < visibleTop) {
      dropdown.scrollTop = itemTop;
    } else if (itemBottom > visibleBottom) {
      dropdown.scrollTop = itemBottom - dropdown.clientHeight;
    }
  }, [selectedFileIndex, showFileDropdown]);

  // Voice state is hosted here (not in the mic button) so the main Send button can stop
  // recording and send the transcript in one tap, the way the mic button drops it in the box.
  const voiceAvailable = useVoiceAvailable();
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voiceErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleVoiceError = useCallback((msg: string) => {
    setVoiceError(msg);
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
    voiceErrorTimer.current = setTimeout(() => setVoiceError(null), 4000);
  }, []);
  useEffect(() => () => {
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
  }, []);
  const noopTranscript = useCallback(() => {}, []);
  const { state: voiceState, toggle: voiceToggle, stop: voiceStop } = useVoiceInput(
    onVoiceTranscript ?? noopTranscript,
    handleVoiceError,
  );
  const isRecording = voiceState === 'recording';
  const isTranscribing = voiceState === 'transcribing';

  // 사람의 답을 받는 패널이 열려 있는지: 모델의 질문이나 MCP 서버의 입력 요청.
  const hasQuestionPanel = pendingPermissionRequests.some(
    (r) => r.toolName === 'AskUserQuestion' || r.toolName === MCP_ELICITATION_TOOL_NAME
  );

  // Hide the thinking/status bar while any permission request is pending
  const hasPendingPermissions = pendingPermissionRequests.length > 0;
  const hasActivityIndicator = Boolean(activity && !hasPendingPermissions);

  const hasQueuedDraft = queuedDrafts.length > 0;
  const canQueueDraft = isLoading && Boolean(input.trim() || attachedFiles.length > 0);
  // 대기열에 이미 있어도 "업데이트"가 아니다 — 뒤에 한 건 더 붙는다.
  const submitHint = canQueueDraft
    ? hasQueuedDraft
      ? t('input.hintText.queueAnother', {
          defaultValue: 'Enter to add to the queue ({{count}} waiting)',
          count: queuedDrafts.length,
        })
      : t('input.hintText.queue', { defaultValue: 'Enter to queue your next message' })
    : sendByCtrlEnter
      ? t('input.hintText.ctrlEnter')
      : t('input.hintText.enter');
  const submitAriaLabel = canQueueDraft
    ? hasQueuedDraft
      ? t('input.queue.addAnother', { defaultValue: 'Add to the queue' })
      : t('input.queue.sendNext', { defaultValue: 'Queue next message' })
    : isLoading
      ? t('input.stop')
      : t('input.send');

  // z-20: 이 칸은 `contain` 때문에 따로 쌓인다. z 없이 두면 위로 띄운 예약 창·활동 표시가
  // 타임라인의 고정 헤더(sticky z-10) 아래로 깔려 가로로 잘려 보인다.
  return (
    <div className="chat-composer-shell relative z-20 flex-shrink-0 px-2 pb-2 pt-0 sm:px-4 sm:pb-4 md:px-4 md:pb-6">
      {!hasPendingPermissions && (
        <div className="pointer-events-none absolute bottom-full left-1/2 z-10 w-[calc(100%-1rem)] max-w-chat -translate-x-1/2 translate-y-px bg-transparent sm:w-[calc(100%-2rem)]">
          <ActivityIndicator activity={activity} onAbort={onAbortSession} isInputFocused={isInputFocused} />
        </div>
      )}

      {pendingPermissionRequests.length > 0 && (
        <div className="mx-auto mb-3 max-w-chat">
          <PermissionRequestsBanner
            pendingPermissionRequests={pendingPermissionRequests}
            handlePermissionDecision={handlePermissionDecision}
            handleGrantToolPermission={handleGrantToolPermission}
          />
        </div>
      )}

      {isEditingSentMessage && (
        <div className="mx-auto mb-2 flex max-w-chat items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
          {editingMode === 'cut' ? (
            <ScissorsIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          ) : (
            <PencilIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          )}
          <span className="min-w-0 flex-1">
            {editingMode === 'cut' ? t('composer.editing.cutTitle') : t('composer.editing.title')}
            {' — '}
            <span className="text-muted-foreground">
              {editingMode === 'cut'
                ? t('composer.editing.cutAppliesOnSend')
                : t('composer.editing.filesNotReverted')}
            </span>
          </span>
          <button
            type="button"
            onClick={onCancelEditMessage}
            className="shrink-0 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('composer.editing.cancel')}
          </button>
        </div>
      )}

      {queuedDrafts.map((draft, index) => (
        <QueuedMessageCard
          key={`${index}-${draft.content.slice(0, 32)}`}
          content={draft.content}
          attachmentCount={draft.uploadedAttachments?.length ?? draft.attachments.length}
          position={index + 1}
          queueLength={queuedDrafts.length}
          onEdit={() => onEditQueuedDraft(index)}
          onDelete={() => onDeleteQueuedDraft(index)}
          // 슬래시 명령은 그 자체로 한 턴이라 끼워 넣을 수 없다.
          onSteer={canSteerQueuedDrafts && onSteerQueuedDraft && !draft.content.trimStart().startsWith('/')
            ? () => onSteerQueuedDraft(index)
            : undefined}
        />
      ))}

      {pendingSteers.map((steer) => (
        <SteeredMessageCard key={steer.messageId} steer={steer} />
      ))}

      {aboveInput}

      {!hasQuestionPanel && <div className="relative mx-auto max-w-chat">
        {inputPopover}
        {schedulePanelOpen && scheduledMessages && onCancelScheduledMessage && (
          <ScheduledMessagesPanel
            ref={schedulePanelRef}
            scheduledMessages={scheduledMessages}
            onCancel={onCancelScheduledMessage}
            onClose={() => setScheduleOpen(false)}
          />
        )}
        {sessionMention?.isOpen && <SessionMentionDropdown controller={sessionMention} />}
        {showFileDropdown && filteredFiles.length > 0 && !sessionMention?.isOpen && (
          <div
            ref={fileDropdownRef}
            className="absolute bottom-full left-0 right-0 z-50 mb-2 max-h-48 overflow-y-auto rounded-xl border border-border/50 bg-card/95 shadow-lg backdrop-blur-md"
          >
            {filteredFiles.map((file, index) => (
              <div
                key={file.path}
                ref={index === selectedFileIndex ? selectedFileRef : undefined}
                className={`cursor-pointer touch-manipulation border-b border-border/30 px-4 py-3 last:border-b-0 ${
                  index === selectedFileIndex
                    ? 'bg-primary/8 text-primary'
                    : 'text-foreground hover:bg-accent/50'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file);
                }}
              >
                <div className="text-sm font-medium">{file.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{file.path}</div>
              </div>
            ))}
          </div>
        )}

        <CommandMenu
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          onSelect={onCommandSelect}
          onClose={onCloseCommandMenu}
          position={commandMenuPosition}
          isOpen={isCommandMenuOpen}
          frequentCommands={frequentCommands}
          emptyMessage={t(
            commandMenuKind === 'skills' ? (isLoadingSkills ? 'input.loadingSkills' : 'input.noSkills') : 'input.noCommands',
          )}
        />

        <PromptInput
          onSubmit={onSubmit as (event: FormEvent<HTMLFormElement>) => void}
          status={isLoading ? 'streaming' : 'ready'}
          className={[
            isTextareaExpanded ? 'chat-input-expanded' : '',
            hasActivityIndicator ? 'rounded-t-none' : '',
          ].filter(Boolean).join(' ')}
          {...getRootProps()}
        >
          {isDragActive && (
            <div className="absolute inset-0 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/50 bg-primary/15">
              <div className="rounded-xl border border-border/30 bg-card p-4 shadow-lg">
                <svg className="mx-auto mb-2 h-8 w-8 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
                  />
                </svg>
                <p className="text-sm font-medium">Drop files here</p>
              </div>
            </div>
          )}

          {attachedFiles.length > 0 && (
            <PromptInputHeader>
              <div className="rounded-xl bg-muted/40 p-2">
                <div className="flex flex-wrap gap-2">
                  {attachedFiles.map((file, index) => (
                    <ComposerAttachment
                      key={`${file.name}-${file.lastModified}-${index}`}
                      file={file}
                      onRemove={() => onRemoveAttachment(index)}
                      error={fileErrors.get(file.name)}
                    />
                  ))}
                </div>
              </div>
            </PromptInputHeader>
          )}

          <input {...getInputProps()} />

          <PromptInputBody>
            <div ref={inputHighlightRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
              <div className="chat-input-placeholder block w-full whitespace-pre-wrap break-words px-4 py-2 text-sm leading-6 text-transparent">
                {renderInputWithMentions(input)}
              </div>
            </div>

            <PromptInputTextarea
              ref={textareaRef}
              dir="auto"
              value={input}
              onChange={onInputChange}
              onClick={onTextareaClick}
              onKeyDown={onTextareaKeyDown}
              onPaste={onTextareaPaste}
              onDragOver={(event) => {
                sessionMention?.handleDragOver(event);
              }}
              onDrop={(event) => {
                sessionMention?.handleDrop(event);
              }}
              onScroll={(event) => onTextareaScrollSync(event.target as HTMLTextAreaElement)}
              onFocus={() => onInputFocusChange?.(true)}
              onBlur={() => onInputFocusChange?.(false)}
              onCompositionStart={() => onCompositionStart?.()}
              onCompositionEnd={() => onCompositionEnd?.()}
              onInput={onTextareaInput}
              placeholder={placeholder}
            />
        </PromptInputBody>

        {/* 휴대폰에서는 늘 한 줄이다. 단추가 폭을 넘으면 줄을 바꾸지 않고 왼쪽 도구만 옆으로 넘긴다. */}
        <PromptInputFooter className="gap-x-1 px-2 sm:gap-x-2 sm:px-3 lg:flex-wrap lg:gap-y-1">
          <PromptInputTools
            className={cn(
              'min-w-0 gap-0 sm:gap-1 [&>*]:shrink-0',
              // 음성 오류 말풍선은 줄 위로 뜬다. 넘기는 칸이면 잘리므로 그동안은 풀어 둔다.
              !voiceError && 'scrollbar-hide max-sm:overflow-x-auto',
            )}
          >
            <PromptInputButton
              tooltip={{ content: t('input.attachFiles') }}
              onClick={openAttachmentPicker}
              aria-label={t('input.attachFiles')}
            >
              <PaperclipIcon />
            </PromptInputButton>

            {onVoiceTranscript && voiceAvailable && (
              <VoiceInputButton state={voiceState} onToggle={voiceToggle} errorMsg={voiceError} />
            )}

            <TokenUsageSummary usage={tokenBudget} onClick={onShowTokenUsage} compactOnMobile />

            {/* 메뉴는 바깥을 누르면 닫힌다. 단추까지 바깥으로 치면 닫혔다가 다시 열려 끌 수 없다. */}
            <PromptInputButton
              tooltip={{ content: t('input.showSkills') }}
              aria-label={t('input.showSkills')}
              onMouseDown={(event: MouseEvent) => event.stopPropagation()}
              onClick={() => onToggleCommandMenu('skills')}
            >
              <SparklesIcon />
            </PromptInputButton>
            <PromptInputButton
              tooltip={{ content: t('input.showCommands') }}
              aria-label={t('input.showCommands')}
              onMouseDown={(event: MouseEvent) => event.stopPropagation()}
              onClick={() => onToggleCommandMenu('commands')}
            >
              <SquareSlashIcon />
            </PromptInputButton>

            {showSchedules && scheduledMessages && (
              <ScheduledMessagesTrigger
                ref={scheduleTriggerRef}
                scheduledMessages={scheduledMessages}
                open={schedulePanelOpen}
                onToggle={() => setScheduleOpen((value) => !value)}
              />
            )}

            {hasInput && (
              <PromptInputButton
                tooltip={{ content: t('input.clearInput', { defaultValue: 'Clear input' }) }}
                onClick={onClearInput}
                className="hidden sm:flex"
              >
                <XIcon />
              </PromptInputButton>
            )}

          </PromptInputTools>

          {/* 자리가 모자라면 모델 이름부터 줄어든다. 그래도 모자라면 왼쪽 도구가 옆으로 넘어간다. */}
          <div className="ml-auto flex items-center justify-end gap-1 max-sm:min-w-[9.25rem] max-sm:shrink-[100] sm:shrink-0 sm:gap-2">
            {onScheduleMessage && (
              <ScheduleMessagePopover
                disabled={!input.trim()}
                onSchedule={onScheduleMessage}
                sourceSessionId={scheduleSourceSessionId}
              />
            )}

            {onSelectModel && onSelectEffort && (
              <ComposerModelMenu
                effort={effort ?? ''}
                effortOptions={availableEffortOptions ?? []}
                onSelectEffort={onSelectEffort}
                model={model ?? ''}
                modelOptions={availableModelOptions ?? []}
                onSelectModel={onSelectModel}
                modelsLoading={modelsLoading ?? false}
              />
            )}

            {onSelectPermissionMode && permissionMode && availablePermissionModes && (
              <ComposerPermissionMenu
                permissionMode={permissionMode}
                permissionModes={availablePermissionModes}
                onSelectPermissionMode={onSelectPermissionMode}
                providerLabel={providerLabel ?? ''}
              />
            )}

            <PromptInputSubmit
              onClick={
                canQueueDraft
                  ? (e: MouseEvent<HTMLButtonElement>) => {
                      e.preventDefault();
                      onSubmit(e);
                    }
                  : isLoading
                    ? onAbortSession
                    : isRecording
                      ? (e: MouseEvent<HTMLButtonElement>) => {
                          e.preventDefault();
                          voiceStop({ send: true });
                        }
                      : undefined
              }
              disabled={
                isLoading
                  ? false
                  : isRecording
                    ? false
                    : isTranscribing
                      ? true
                      : !input.trim() && attachedFiles.length === 0
              }
              aria-label={submitAriaLabel}
              title={submitAriaLabel}
              className="h-9 w-9 sm:h-10 sm:w-10"
            >
              {isTranscribing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : canQueueDraft ? (
                <ArrowUpIcon className="h-4 w-4" />
              ) : undefined}
            </PromptInputSubmit>
          </div>

          <div
            className={`order-last hidden basis-full px-2 text-center text-xs leading-4 text-muted-foreground/50 transition-opacity duration-200 lg:block ${
              input.trim() && !canQueueDraft ? 'opacity-0' : 'opacity-100'
            }`}
          >
            {submitHint}
          </div>
        </PromptInputFooter>
      </PromptInput>
      </div>}
    </div>
  );
}
