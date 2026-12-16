import { LockOpen } from 'lucide-react';
import type { TFunction } from 'i18next';

import { openProjectLock } from '@/shared/projectLocks';
import { cn } from '@/shared/utils';

type ProjectLockButtonProps = {
  lockKey: string;
  name: string;
  /** 잠금을 걸어 두었고 지금 풀려 있는지. 이때는 마우스를 올리지 않아도 보인다. */
  isUnlocked: boolean;
  className: string;
  t: TFunction;
};

/** Rendered on an accessible project row and group header to lock it, or to re-lock one that is currently unlocked. */
export default function ProjectLockButton({ lockKey, name, isUnlocked, className, t }: ProjectLockButtonProps) {
  const label = t(isUnlocked ? 'sidebar:projectLock.unlockedHint' : 'sidebar:projectLock.lockHint');
  const open = () => openProjectLock({ key: lockKey, name });
  return (
    // 프로젝트 행 전체가 button 이라 그 안에는 button 을 넣을 수 없다.
    <div
      role="button"
      tabIndex={0}
      aria-label={`${label}: ${name}`}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        open();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        open();
      }}
      className={cn(
        'flex shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent focus-visible:opacity-100',
        className,
        isUnlocked && 'opacity-100',
      )}
    >
      {/* 그림은 지금 상태다. 이 단추는 들어갈 수 있는 곳에만 있으므로 늘 열린 자물쇠다. */}
      <LockOpen className="h-3 w-3" />
    </div>
  );
}
