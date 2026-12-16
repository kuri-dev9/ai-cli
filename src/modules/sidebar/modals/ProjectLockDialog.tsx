import { ProjectLockForm } from '@/modules/project-locks';
import { closeProjectLock, useProjectLocks } from '@/shared/projectLocks';
import { Dialog, DialogContent, DialogTitle } from '@/shared/ui';

/** Rendered by SidebarModals; opens for whichever project, session or group last asked to be locked or unlocked. */
export default function ProjectLockDialog() {
  const { target } = useProjectLocks();
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) closeProjectLock(); }}>
      <DialogContent className="max-w-sm" aria-label={target?.name}>
        <DialogTitle>{target?.name}</DialogTitle>
        {target && (
          <div className="p-5">
            <p className="mb-3 truncate text-base font-semibold text-foreground">{target.name}</p>
            <ProjectLockForm key={target.key} lockKey={target.key} onCancel={closeProjectLock} onDone={closeProjectLock} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
