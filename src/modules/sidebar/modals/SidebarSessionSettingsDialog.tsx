import { Settings2, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { ProjectLockForm } from '@/modules/project-locks';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';

type SidebarSessionSettingsDialogProps = {
  open: boolean;
  sessionId: string;
  /** 저장된 이름. 고치는 중인 값은 `nameDraft` 다. */
  sessionName: string;
  nameDraft: string;
  onNameDraftChange: (draft: string) => void;
  onSaveName: () => void;
  onClose: () => void;
  t: TFunction;
};

/** Rendered by SessionOptions and by the compact SidebarSessionItem: one session's name and lock, without opening it. */
export default function SidebarSessionSettingsDialog({
  open,
  sessionId,
  sessionName,
  nameDraft,
  onNameDraftChange,
  onSaveName,
  onClose,
  t,
}: SidebarSessionSettingsDialogProps) {
  const title = t('sidebar:sessions.settings');
  const canSave = nameDraft.trim() !== '' && nameDraft.trim() !== sessionName.trim();

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogTitle>{title}</DialogTitle>
        <div className="flex items-center gap-2 border-b border-border/60 px-5 py-3">
          <Settings2 className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('sidebar:tooltips.cancel')}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-5 px-5 py-4">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (canSave) onSaveName();
            }}
          >
            <label className="block space-y-1.5 text-sm font-medium text-foreground">
              <span>{t('sidebar:sessions.nameLabel')}</span>
              <span className="flex gap-2">
                <Input value={nameDraft} autoComplete="off" onChange={(event) => onNameDraftChange(event.target.value)} />
                <Button type="submit" size="sm" className="h-9 shrink-0" disabled={!canSave}>{t('sidebar:actions.save')}</Button>
              </span>
            </label>
          </form>
          <section className="space-y-2 border-t border-border/60 pt-4">
            <h3 className="text-sm font-medium text-foreground">{t('sidebar:projectLock.title')}</h3>
            <ProjectLockForm
              lockKey={`session:${sessionId}`}
              // 다시 잠그면 이 대화를 더 볼 수 없으니 창도 닫는다.
              onDone={(mode) => { if (mode === 'unlocked') onClose(); }}
            />
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
