import type { ComponentProps } from 'react';
import { Pin } from 'lucide-react';

import { Button } from '@/shared/ui';
import SidebarRecentConversations from '@/modules/sidebar/SidebarRecentConversations';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';

type SidebarPinnedSessionsProps = Pick<
  ComponentProps<typeof SidebarRecentConversations>,
  'selectedSession' | 'currentTime' | 'sessionActions' | 'onConversationSelect' | 't'
> & {
  /** 대화 탭에서만 고정 목록을 그린다. 다른 탭에서는 읽기·저장 실패 안내만 보인다. */
  showSessions: boolean;
};

/**
 * 사이드바 맨 위의 "고정" 칸. SidebarContent 가 대화 탭 위에 그리고, 프로젝트 탭과
 * 검색 결과 위에서는 고정 읽기·저장이 실패했을 때 다시 시도 안내만 보인다.
 */
export default function SidebarPinnedSessions({ showSessions, ...listProps }: SidebarPinnedSessionsProps) {
  const pins = useSessionPins();
  const hasSessions = showSessions && Boolean(pins?.sessions.length);
  if (!pins || (!pins.hasError && !hasSessions)) return null;

  const { t } = listProps;
  return (
    <div className="mx-1 mb-2 border-b border-border/60 pb-2" data-testid="pinned-sessions-section">
      {pins.hasError && (
        <div role="alert" className="px-2 py-2 text-xs text-muted-foreground">
          <p>{t('pinned.error')}</p>
          <Button variant="ghost" size="sm" className="mt-1 h-7 text-xs" onClick={() => void pins.refresh()}>
            {t('buttons.retry', { ns: 'common' })}
          </Button>
        </div>
      )}
      {hasSessions && (
        <>
          <div className="flex items-center justify-between px-3 pb-1.5 pt-0.5">
            <span className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <Pin className="h-3 w-3" aria-hidden="true" />
              {t('pinned.title')}
            </span>
            <span className="text-[10px] tabular-nums text-muted-foreground/70">{pins.sessions.length}</span>
          </div>
          <SidebarRecentConversations
            {...listProps}
            listKind="pinned"
            conversations={pins.sessions}
            total={pins.sessions.length}
            hasMore={false}
            isLoading={false}
            isLoadingMore={false}
            hasError={false}
            onLoadMore={() => {}}
            onRetry={() => void pins.refresh()}
          />
        </>
      )}
    </div>
  );
}
