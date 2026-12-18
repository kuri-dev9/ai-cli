import { memo, useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Loader2, MoreHorizontal, Pin, PinOff, Settings2, Trash2 } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Badge, Dialog, DialogContent, DialogTitle, LLMProviderLogo, Tooltip, buttonVariants } from '@/shared/ui';
import { cn, getAgentMark } from '@/shared/utils';
import type { LLMProvider, Project, ProjectSession, SessionWithProvider } from '@/shared/types';
import { PROVIDER_LABELS, createSessionViewModel, formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { useCompactSidebar } from '@/modules/sidebar/hooks/useCompactSidebar';
import { useProviderSessionIdCopy } from '@/modules/sidebar/hooks/useProviderSessionIdCopy';
import SessionOptions from '@/modules/sidebar/SessionOptions';
import SessionPinButton from '@/modules/sidebar/SessionPinButton';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';
import SidebarSessionSettingsDialog from '@/modules/sidebar/modals/SidebarSessionSettingsDialog';
import AwaitingAnswerBadge from '@/modules/sidebar/AwaitingAnswerBadge';
import { PROJECT_ACTIVITY_DOT_CLASSES } from '@/modules/sidebar/utils/projectActivity';
import { usePendingApprovals } from '@/shared/context/SessionProtectionContext';
import { RoomSessionBadge } from '@/modules/rooms';
import { shortSessionAddress, writeDraggedSession } from '@/modules/chat';

type SidebarSessionItemProps = {
  project: Project;
  session: SessionWithProvider;
  selectedSession: ProjectSession | null;
  isProcessing: boolean;
  needsAttention: boolean;
  currentTime: Date;
  /** Resolved for this row, so a keystroke elsewhere does not invalidate it. */
  isEditing: boolean;
  renameDraft: string;
  onRenameDraftChange: (draft: string) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  /** Branches this session into an independent one; absent when its provider cannot. */
  onForkSession?: (session: SessionWithProvider) => void;
  /** Opens the project picker for this session; absent when its provider cannot move. */
  onMoveSession?: (session: SessionWithProvider) => void;
  /**
   * Replaces the provider logo at the start of the row with a clickable mark of
   * its own, e.g. a room's members. A row with one also drops the room badge
   * under its title, since the mark already says it is a room.
   */
  leading?: { content: ReactNode; label: string; expanded: boolean; onClick: () => void };
  /** Drops the room badge under the title, for rows already drawn inside their room. */
  hideRoomBadge?: boolean;
  /** Set by a folded room whose member waits for an answer; the row's own session is looked up here. */
  memberAwaitsAnswer?: boolean;
  t: TFunction;
};

/** Rendered by SidebarProjectSessions for one session row, including its settings, copy and delete controls. */
function SidebarSessionItem({
  project,
  session,
  selectedSession,
  isProcessing,
  needsAttention,
  currentTime,
  isEditing,
  renameDraft,
  onRenameDraftChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onProjectSelect,
  onSessionSelect,
  onDeleteSession,
  onForkSession,
  onMoveSession,
  leading,
  hideRoomBadge = false,
  memberAwaitsAnswer = false,
  t,
}: SidebarSessionItemProps) {
  const isCompact = useCompactSidebar();
  const pins = useSessionPins();
  const isPinned = pins?.pinnedIds.has(session.id) ?? false;
  const sessionView = createSessionViewModel(session, currentTime, t);
  const isSelected = selectedSession?.id === session.id;
  const compactSessionAge = formatCompactAge(sessionView.sessionTime, currentTime);
  const [isMobileOptionsOpen, setIsMobileOptionsOpen] = useState(false);
  // 답을 기다리는 대화는 보고 있는 중이어도 표시한다. 답변 창을 놓치면 그대로 멈춰 있기 때문이다.
  const awaitsAnswer = usePendingApprovals().has(session.id) || memberAwaitsAnswer;
  const showAttentionIndicator = !awaitsAnswer && needsAttention && !isSelected;
  const showRecentIndicator = !awaitsAnswer && !showAttentionIndicator && !isProcessing && sessionView.isActive;
  const indicatorLabel = awaitsAnswer
    ? t('tooltips.sessionAwaitingAnswer')
    : showAttentionIndicator
      ? t('tooltips.attentionRequiredIndicator', { defaultValue: 'Session needs attention' })
      : t('tooltips.activeSessionIndicator');
  const indicatorColor = awaitsAnswer
    ? PROJECT_ACTIVITY_DOT_CLASSES.awaiting
    : showAttentionIndicator ? PROJECT_ACTIVITY_DOT_CLASSES.attention : 'bg-green-500';
  const agentMark = getAgentMark(session.__provider, session.localModel);
  const providerLabel = session.localModel?.name ?? PROVIDER_LABELS[session.__provider];

  // The desktop controls live in SessionOptions; the bottom sheet below has its own.
  const { copyState, copyLabel, setOptionsOpen, handleCopyAction, isCopyPending, CopyStateIcon } =
    useProviderSessionIdCopy(session.id, providerLabel);

  // Sessions are owned by a project identified by `projectId` (DB primary key)
  // after the projectName → projectId migration.
  const selectMobileSession = () => {
    onProjectSelect(project);
    onSessionSelect(session, project.projectId);
  };

  const requestDeleteSession = () => {
    onDeleteSession(session.id, sessionView.sessionName);
  };

  const setMobileOptionsOpen = (open: boolean) => {
    setIsMobileOptionsOpen(open);
    setOptionsOpen(open);
  };

  // The row itself is a link (or a tap target on mobile), so the leading mark
  // is a span with button semantics and keeps its click from opening the session.
  const activateLeading = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    leading?.onClick();
  };

  const renderLeading = () => (leading ? (
    <span
      role="button"
      tabIndex={0}
      aria-label={leading.label}
      aria-expanded={leading.expanded}
      title={leading.label}
      onClick={activateLeading}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') activateLeading(event);
      }}
      className="flex-shrink-0 rounded-md transition-colors hover:bg-accent"
    >
      {leading.content}
    </span>
  ) : (
    <div
      className={cn(
        'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md',
        isSelected ? 'bg-primary/15' : 'bg-muted/50',
      )}
    >
      <LLMProviderLogo provider={agentMark} className="h-3 w-3" />
    </div>
  ));

  const openMobileSettings = () => {
    setMobileOptionsOpen(false);
    onStartEditingSession(project.projectId, session.id, sessionView.sessionName);
  };

  return (
    <div className="group relative">
      {(awaitsAnswer || showAttentionIndicator || showRecentIndicator) && (
        <div className="absolute left-0 top-1/2 -translate-x-1 -translate-y-1/2 transform">
          <Tooltip
            content={indicatorLabel}
            position="right"
          >
            <div
              role="status"
              aria-label={indicatorLabel}
              className={cn('h-2 w-2 animate-pulse rounded-full', indicatorColor)}
            />
          </Tooltip>
        </div>
      )}

      {isCompact && (
      <div>
        <div
          className={cn(
            'p-2 mx-3 my-0.5 rounded-md bg-card border active:scale-[0.98] transition-all duration-150 relative',
            // 테두리와 바탕색은 지금 보고 있는 대화에만 쓴다. 최근에 움직인 대화는
            // 왼쪽 초록 점으로 충분하고, 테두리까지 두르면 그쪽이 선택된 것처럼 보인다.
            isSelected
              ? 'border-primary/60 bg-primary/15'
              : awaitsAnswer ? 'border-violet-500/50 bg-violet-500/10'
              : isProcessing ? 'border-border/60 bg-muted/20' : 'border-border/30',
          )}
          onClick={selectMobileSession}
        >
          <div className="flex items-center gap-2">
            {renderLeading()}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <div
                  className={cn('min-w-0 flex-1 truncate text-sm text-foreground', isSelected ? 'font-medium' : 'font-normal')}
                  title={sessionView.sessionName}
                >
                  {sessionView.sessionName}
                </div>
                {awaitsAnswer ? (
                  <AwaitingAnswerBadge className="ml-auto" t={t} />
                ) : isProcessing ? (
                  <span className="ml-auto flex-shrink-0">
                    <Tooltip content={t('tooltips.processingSessionIndicator', 'Processing session')} position="top">
                      <span className="flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground">
                        <Loader2 className="h-3 w-3 animate-spin" />
                      </span>
                    </Tooltip>
                  </span>
                ) : compactSessionAge && (
                  <span className="ml-auto flex-shrink-0 text-[11px] text-muted-foreground">{compactSessionAge}</span>
                )}
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                {sessionView.messageCount > 0 && (
                  <Badge variant="secondary" className="px-1 py-0 text-xs">
                    {sessionView.messageCount}
                  </Badge>
                )}
                {!leading && !hideRoomBadge && <RoomSessionBadge sessionId={session.id} />}
              </div>
            </div>

            {/* 모바일 행에는 마우스가 없으니 고정한 대화에만 핀을 보인다. 고정은 옵션 시트에서 한다. */}
            <SessionPinButton sessionId={session.id} sessionName={sessionView.sessionName} visibility="pinnedOnly" t={t} />
            <button
              type="button"
              aria-label={`Session options for ${sessionView.sessionName}`}
              aria-haspopup="dialog"
              aria-expanded={isMobileOptionsOpen}
              className="ml-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted active:scale-95"
              onClick={(event) => {
                event.stopPropagation();
                setMobileOptionsOpen(true);
              }}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </div>
        </div>

        <Dialog open={isMobileOptionsOpen} onOpenChange={setMobileOptionsOpen}>
          <DialogContent
            aria-describedby="mobile-session-options-description"
            animationClassName="animate-bottom-sheet-content-show motion-reduce:animate-none"
            className="bottom-0 left-0 top-auto max-w-none translate-x-0 translate-y-0 rounded-b-none rounded-t-2xl border-x-0 border-b-0 px-4 pb-safe-area-inset-bottom pt-3"
          >
            <DialogTitle>Session options</DialogTitle>
            <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-muted-foreground/30" aria-hidden="true" />

            <div className="mb-4 flex items-center gap-3 px-1">
              <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-muted">
                <LLMProviderLogo provider={agentMark} className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground" title={sessionView.sessionName}>
                  {sessionView.sessionName}
                </p>
                <p id="mobile-session-options-description" className="text-xs text-muted-foreground">
                  {providerLabel} session
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={openMobileSettings}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3 text-left text-foreground transition-colors active:bg-muted"
              >
                <Settings2 className="h-5 w-5 flex-shrink-0" />
                <span className="text-sm font-medium">{t('sidebar:sessions.settings')}</span>
              </button>

              {pins && (
                <button
                  type="button"
                  disabled={!pins.ready || pins.pendingSessionId !== null}
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    void pins.setPinned(session.id, !isPinned);
                  }}
                  className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-border bg-muted/35 px-4 py-3 text-left text-foreground transition-colors active:bg-muted disabled:opacity-50"
                >
                  {isPinned ? <PinOff className="h-5 w-5 flex-shrink-0" /> : <Pin className="h-5 w-5 flex-shrink-0" />}
                  <span className="text-sm font-medium">{isPinned ? t('sidebar:pinned.unpin') : t('sidebar:pinned.pin')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleCopyAction}
                disabled={isCopyPending}
                className={cn(
                  'flex min-h-12 w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors',
                  copyState === 'copied'
                    ? 'border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-300'
                    : copyState === 'error'
                      ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                      : 'border-border bg-muted/35 text-foreground active:bg-muted',
                )}
              >
                {isCopyPending ? (
                  <Loader2 className="h-5 w-5 flex-shrink-0 animate-spin" />
                ) : (
                  <CopyStateIcon className="h-5 w-5 flex-shrink-0" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{copyLabel}</span>
                  {copyState === 'error' && (
                    <span className="mt-0.5 block text-xs">Tap to try again.</span>
                  )}
                </span>
              </button>

              {!isProcessing && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    requestDeleteSession();
                  }}
                  className="flex min-h-12 w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-red-600 transition-colors active:bg-red-500/10 dark:text-red-400"
                >
                  <Trash2 className="h-5 w-5 flex-shrink-0" />
                  <span className="text-sm font-medium">Archive or delete session</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setMobileOptionsOpen(false)}
              className="mb-3 mt-2 min-h-11 w-full rounded-xl text-sm font-medium text-muted-foreground transition-colors active:bg-muted"
            >
              Cancel
            </button>
          </DialogContent>
        </Dialog>
        <SidebarSessionSettingsDialog
          open={isEditing}
          sessionId={session.id}
          sessionName={sessionView.sessionName}
          nameDraft={renameDraft}
          onNameDraftChange={onRenameDraftChange}
          onSaveName={() => onSaveEditingSession(project.projectId, session.id, renameDraft, session.__provider)}
          onClose={onCancelEditingSession}
          t={t}
        />
      </div>
      )}

      {!isCompact && (
      <div>
        <a
          href={`/session/${session.id}`}
          aria-current={isSelected ? 'page' : undefined}
          // 입력창으로 끌어다 놓으면 이 대화가 `@프로젝트 · 제목(#번호)` 로 들어간다. 프로젝트 행의
          // 끌기(그룹 옮기기)로 올라가지 않게 여기서 멈춘다.
          draggable={!isEditing}
          onDragStart={(event) => {
            event.stopPropagation();
            writeDraggedSession(event.dataTransfer, {
              sessionId: session.id,
              shortId: shortSessionAddress(session.id),
              title: sessionView.sessionName,
              projectLabel: project.displayName,
            });
          }}
          className={cn(
            buttonVariants({ variant: 'ghost' }),
            'h-auto w-full justify-start rounded-md border bg-card p-2 text-left font-normal transition-all duration-150',
            // 오른쪽에 핀 단추와 옵션 단추가 겹쳐 앉을 자리.
            pins ? 'pr-[4.5rem]' : 'pr-11',
            isSelected
              ? 'border-primary/60 bg-primary/15 hover:bg-primary/20'
              : awaitsAnswer ? 'border-violet-500/50 bg-violet-500/10 hover:bg-violet-500/15'
              : isProcessing ? 'border-border/60 bg-muted/20 hover:bg-muted/25' : 'border-border/30 hover:bg-accent/50',
          )}
          // Left-click keeps in-app navigation; Ctrl/Cmd/middle-click and the
          // native right-click menu use the href to open a new tab/window.
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onSessionSelect(session, project.projectId);
          }}
        >
          <div className="flex w-full min-w-0 items-center gap-2">
            {renderLeading()}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <div
                  className={cn('min-w-0 flex-1 truncate text-sm text-foreground', isSelected ? 'font-medium' : 'font-normal')}
                  title={sessionView.sessionName}
                >
                  {sessionView.sessionName}
                </div>
                {awaitsAnswer ? (
                  <AwaitingAnswerBadge
                    className={cn('ml-auto transition-opacity duration-200', isEditing ? 'opacity-0' : 'group-hover:opacity-0')}
                    t={t}
                  />
                ) : isProcessing ? (
                  <span
                    className={cn(
                      'ml-auto flex-shrink-0 transition-opacity duration-200',
                      isEditing ? 'opacity-0' : 'group-hover:opacity-0',
                    )}
                  >
                    <Tooltip content={t('tooltips.processingSessionIndicator', 'Processing session')} position="top">
                      <span className="flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground">
                        <Loader2 className="h-3 w-3 animate-spin" />
                      </span>
                    </Tooltip>
                  </span>
                ) : compactSessionAge && (
                  <span
                    className={cn(
                      'ml-auto flex-shrink-0 text-[11px] text-muted-foreground transition-opacity duration-200',
                      isEditing ? 'opacity-0' : 'group-hover:opacity-0',
                    )}
                  >
                    {compactSessionAge}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                {sessionView.messageCount > 0 && <Badge variant="secondary" className="px-1 py-0 text-xs">{sessionView.messageCount}</Badge>}
                {!leading && !hideRoomBadge && <RoomSessionBadge sessionId={session.id} />}
              </div>
            </div>
          </div>
        </a>

        <SessionOptions
          className="absolute right-2 top-1/2 -translate-y-1/2 transform transition-all duration-200"
          sessionId={session.id}
          sessionName={sessionView.sessionName}
          provider={session.__provider}
          localModel={session.localModel}
          projectId={project.projectId}
          isProcessing={isProcessing}
          isEditing={isEditing}
          renameDraft={renameDraft}
          onRenameDraftChange={onRenameDraftChange}
          onStartEditingSession={onStartEditingSession}
          onCancelEditingSession={onCancelEditingSession}
          onSaveEditingSession={onSaveEditingSession}
          onDeleteSession={onDeleteSession}
          onFork={onForkSession ? () => onForkSession(session) : undefined}
          onMove={onMoveSession ? () => onMoveSession(session) : undefined}
          t={t}
        />
      </div>
      )}
    </div>
  );
}

/**
 * Memoized: a websocket session delta re-renders the sidebar roughly every
 * 0.5-2s during a run, and a rename keystroke re-renders it per character.
 *
 * SidebarProjectSessions hands every row but the one being renamed a constant
 * draft, and the session objects come from a per-project cache, so the compare
 * succeeds for the rest. See sidebarRowProps.test.tsx.
 */
export default memo(SidebarSessionItem);
