import { Lock } from 'lucide-react';
import type { TFunction } from 'i18next';

import { openProjectLock } from '@/shared/projectLocks';

type SidebarLockedRowProps = {
  name: string;
  /** 풀어야 할 잠금. 워크트리처럼 다른 프로젝트의 잠금을 따를 때도 있다. */
  lockKey: string;
  t: TFunction;
};

/** Rendered by SidebarProjectList and SidebarProjectSessions in place of a locked project's or session's row; clicking it asks for the lock password. */
export default function SidebarLockedRow({ name, lockKey, t }: SidebarLockedRowProps) {
  return (
    <button
      type="button"
      onClick={() => openProjectLock({ key: lockKey, name })}
      title={t('sidebar:projectLock.unlockHint')}
      className="flex w-full items-center gap-3 rounded-md p-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent/50"
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center">
        <Lock className="h-3.5 w-3.5" />
      </span>
      <span className="truncate">{name}</span>
    </button>
  );
}
