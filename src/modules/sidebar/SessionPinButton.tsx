import { Loader2, Pin } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';

type SessionPinButtonProps = {
  sessionId: string;
  sessionName: string;
  /**
   * `hover`: 고정 안 된 행에서는 행에 마우스를 올렸을 때만 보인다(데스크톱 행).
   * `pinnedOnly`: 고정된 행에서만 보인다(마우스가 없는 모바일 행. 고정은 옵션 시트에서 한다).
   * `always`: 늘 보인다(검색 결과).
   */
  visibility?: 'hover' | 'pinnedOnly' | 'always';
  className?: string;
  t: TFunction;
};

/** 대화 하나를 고정·해제하는 단추. 프로젝트 트리 행, 대화 탭 행(SessionOptions), 대화 검색 결과가 쓴다. */
export default function SessionPinButton({
  sessionId,
  sessionName,
  visibility = 'hover',
  className,
  t,
}: SessionPinButtonProps) {
  const pins = useSessionPins();
  if (!pins) return null;

  const isPinned = pins.pinnedIds.has(sessionId);
  if (visibility === 'pinnedOnly' && !isPinned) return null;

  const label = isPinned ? t('pinned.unpin') : t('pinned.pin');
  const isPending = pins.pendingSessionId === sessionId;

  return (
    <button
      type="button"
      className={cn(
        'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
        isPinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
        // 고정 안 된 행까지 단추가 늘 떠 있으면 목록이 어수선하다. 키보드로 오면 보인다.
        visibility === 'hover' && !isPinned && !isPending && 'opacity-0 focus-visible:opacity-100 group-hover:opacity-70 group-hover:hover:opacity-100',
        className,
      )}
      title={label}
      aria-label={`${label}: ${sessionName}`}
      aria-pressed={isPinned}
      disabled={!pins.ready || pins.pendingSessionId !== null}
      onClick={(event) => {
        // 행 자체가 대화를 여는 링크라 눌러도 대화가 열리지 않게 막는다.
        event.stopPropagation();
        event.preventDefault();
        void pins.setPinned(sessionId, !isPinned);
      }}
    >
      {isPending ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Pin className={cn('h-3.5 w-3.5', isPinned && 'fill-primary/20')} />
      )}
    </button>
  );
}
