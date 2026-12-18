import { FolderInput, GitBranch, MoreHorizontal, Pin, PinOff, Settings2, Trash2 } from 'lucide-react';
import type { TFunction } from 'i18next';

import { ActionMenu } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { LLMProvider, SessionLocalModel } from '@/shared/types';
import { useSessionForkingProviders } from '@/shared/hooks/useProviderCapabilities';
import { useProviderSessionIdCopy } from '@/modules/sidebar/hooks/useProviderSessionIdCopy';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';
import SessionPinButton from '@/modules/sidebar/SessionPinButton';
import SidebarSessionSettingsDialog from '@/modules/sidebar/modals/SidebarSessionSettingsDialog';
import { PROVIDER_LABELS } from '@/modules/sidebar/utils/sidebarProjectFormatting';

type SessionOptionsProps = {
  sessionId: string;
  sessionName: string;
  provider: LLMProvider;
  /** A local model answers in this session; only changes the name shown. */
  localModel?: SessionLocalModel;
  /**
   * The project that owns the session. Null where the row does not know it, in
   * which case the settings are withheld rather than guessed — a rename is keyed by project.
   */
  projectId: string | null;
  /** A running session cannot be deleted or forked, matching the Projects row. */
  isProcessing: boolean;
  isEditing: boolean;
  renameDraft: string;
  onRenameDraftChange: (draft: string) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectId: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  /** Bound by the caller, which owns the session object the fork needs. */
  onFork?: () => void;
  /** Opens the project picker; bound by the caller like `onFork`. */
  onMove?: () => void;
  /** Withheld where the row has nowhere to send a delete. */
  canDelete?: boolean;
  className?: string;
  t: TFunction;
};

/**
 * A session row's controls: the options menu, and the settings dialog (name
 * and lock) it opens.
 *
 * Shared by the Projects list and the Conversations list so the two rows cannot
 * drift — the first cut of the Conversations row copied this markup, which is
 * how two rows end up diverging one fix at a time. Callers keep only what is
 * genuinely theirs: where the controls sit, and whether deleting is offered.
 */
export default function SessionOptions({
  sessionId,
  sessionName,
  provider,
  localModel,
  projectId,
  isProcessing,
  isEditing,
  renameDraft,
  onRenameDraftChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onDeleteSession,
  onFork,
  onMove,
  canDelete = true,
  className,
  t,
}: SessionOptionsProps) {
  const providerLabel = localModel?.name ?? PROVIDER_LABELS[provider];
  const { copyState, copyLabel, setOptionsOpen, handleCopyAction, isCopyPending, CopyStateIcon } =
    useProviderSessionIdCopy(sessionId, providerLabel);

  // Read from the backend capability matrix rather than branching on the
  // provider id here; the request is cached module-side, so every row shares one.
  const forkableProviders = useSessionForkingProviders();
  const canFork = Boolean(onFork) && forkableProviders.has(provider) && !isProcessing;
  // Moving is a fork into another project under the hood, so it needs the same
  // capability — and the same idle session, since a running turn is still
  // writing the transcript being copied.
  const canMove = Boolean(onMove) && forkableProviders.has(provider) && !isProcessing;
  // 고정은 행의 핀 단추로도, 이 메뉴로도 한다. 사이드바 밖에서는 고정 목록이 없어 둘 다 숨는다.
  const pins = useSessionPins();
  const isPinned = pins?.pinnedIds.has(sessionId) ?? false;

  const saveRename = () => {
    if (projectId === null) {
      onCancelEditingSession();
      return;
    }
    onSaveEditingSession(projectId, sessionId, renameDraft, provider);
  };

  return (
    <div className={cn('flex items-center gap-1', className)}>
      <SessionPinButton sessionId={sessionId} sessionName={sessionName} t={t} />
      <ActionMenu
        label="Session options"
        ariaLabel={`Session options for ${sessionName}`}
        icon={MoreHorizontal}
        iconOnly
        portal
        variant="ghost"
        size="icon"
        onOpenChange={setOptionsOpen}
        triggerClassName="h-7 w-7 text-muted-foreground opacity-70 hover:bg-muted hover:opacity-100"
        menuClassName="w-[260px] rounded-xl p-1.5 shadow-xl"
        header={(
          <div className="mb-1 border-b border-border px-3 py-2">
            <p className="truncate text-xs font-medium text-foreground" title={sessionName}>
              {sessionName}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{providerLabel} session</p>
          </div>
        )}
        items={[
          ...(projectId !== null ? [{
            key: 'settings',
            label: t('sidebar:sessions.settings'),
            icon: Settings2,
            onSelect: () => onStartEditingSession(projectId, sessionId, sessionName),
          }] : []),
          ...(pins ? [{
            key: 'pin',
            label: isPinned ? t('pinned.unpin') : t('pinned.pin'),
            icon: isPinned ? PinOff : Pin,
            disabled: !pins.ready || pins.pendingSessionId !== null,
            onSelect: () => { void pins.setPinned(sessionId, !isPinned); },
          }] : []),
          {
            key: 'copy',
            label: copyLabel,
            description: copyState === 'error' ? 'Click to try again.' : undefined,
            icon: CopyStateIcon,
            loading: isCopyPending,
            closeOnSelect: false,
            onSelect: handleCopyAction,
          },
          ...(canFork && onFork ? [{
            key: 'fork',
            label: 'Fork session',
            description: 'Continue from a copy, leaving this one untouched.',
            icon: GitBranch,
            onSelect: onFork,
          }] : []),
          ...(canMove && onMove ? [{
            key: 'move',
            label: 'Move to project',
            description: 'Continue this conversation in another project.',
            icon: FolderInput,
            onSelect: onMove,
          }] : []),
          ...(canDelete && !isProcessing ? [{
            key: 'delete',
            label: 'Archive or delete session',
            icon: Trash2,
            isDanger: true,
            showDividerBefore: true,
            onSelect: () => onDeleteSession(sessionId, sessionName),
          }] : []),
        ]}
      />
      <SidebarSessionSettingsDialog
        open={isEditing}
        sessionId={sessionId}
        sessionName={sessionName}
        nameDraft={renameDraft}
        onNameDraftChange={onRenameDraftChange}
        onSaveName={saveRename}
        onClose={onCancelEditingSession}
        t={t}
      />
    </div>
  );
}
