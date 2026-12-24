import { ChevronLeft, ChevronRight, Music } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import type { AppTab, Project, ProjectSession, SessionEstablishedContext } from '@/shared/types';
import { cn } from '@/shared/utils';
import { SESSION_SETTINGS_SLOT_ID } from '@/modules/chat';
import { InviteParticipantButton, ROOM_HEADER_SLOT_ID } from '@/modules/rooms';
import MobileMenuButton from '@/modules/project-workspace/MobileMenuButton';
import WorkspaceTabs from '@/modules/project-workspace/WorkspaceTabs';
import WorkspaceTitle from '@/modules/project-workspace/WorkspaceTitle';

type WorkspaceHeaderProps = {
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  /** 오른쪽 패널에 열린 화면. 그 탭 단추도 켜진 것으로 보인다. */
  sidePanel?: AppTab | null;
  selectedProject: Project;
  selectedSession: ProjectSession | null;
  shouldShowTasksTab: boolean;
  shouldShowBrowserTab: boolean;
  isMobile: boolean;
  onMenuClick: () => void;
  /** 오른쪽 미디어 패널을 열고 닫는다. 연결한 폴더가 없으면 null — 버튼을 두지 않는다. */
  onToggleMediaLibrary: (() => void) | null;
  mediaLibraryOpen: boolean;
  /** 새 대화에서 룸을 열 때 만든 호스트 세션을 알리고 그리로 옮겨 간다. */
  onSessionEstablished: (sessionId: string, context: SessionEstablishedContext) => void;
  onNavigateToSession: (sessionId: string) => void;
};

/** Rendered by WorkspaceMain to show the workspace title alongside the scrollable tab bar. */
export default function WorkspaceHeader({
  activeTab,
  setActiveTab,
  sidePanel = null,
  selectedProject,
  selectedSession,
  shouldShowTasksTab,
  shouldShowBrowserTab,
  isMobile,
  onMenuClick,
  onToggleMediaLibrary,
  mediaLibraryOpen,
  onSessionEstablished,
  onNavigateToSession,
}: WorkspaceHeaderProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const hasOverflow = canScrollLeft || canScrollRight;

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 2);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScrollState();

    const observer = new ResizeObserver(updateScrollState);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);

    return () => observer.disconnect();
  }, [updateScrollState]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

      const maxScrollLeft = el.scrollWidth - el.clientWidth;
      const canMove = event.deltaY < 0 ? el.scrollLeft > 0 : el.scrollLeft < maxScrollLeft;
      if (!canMove) return;

      event.preventDefault();
      const lineMultiplier = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 20 : 1;
      el.scrollBy({ left: event.deltaY * lineMultiplier, behavior: 'auto' });
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const activeTabElement = scrollRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      activeTabElement?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      updateScrollState();
    });

    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, updateScrollState]);

  const scrollTabs = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(180, el.clientWidth * 0.65), behavior: 'smooth' });
  };

  return (
    <header className="pwa-header-safe flex-shrink-0 border-b border-border/60 bg-background/95 px-3 py-1.5 sm:px-4 sm:py-2">
      {/* 휴대폰에서는 제목이 첫 줄, 참가자 단추와 탭이 둘째 줄이다. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:flex-nowrap sm:gap-3">
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:max-w-[min(34%,24rem)] sm:flex-[1_1_18rem]">
          {isMobile && <MobileMenuButton onMenuClick={onMenuClick} />}
          <WorkspaceTitle
            activeTab={activeTab}
            selectedProject={selectedProject}
            selectedSession={selectedSession}
            shouldShowTasksTab={shouldShowTasksTab}
          />

          {/* 새 대화에도 둔다. 첫 마디 전에 참가자를 정해 룸으로 열 수 있다. */}
          {activeTab === 'chat' && (
            <InviteParticipantButton
              // 대화가 바뀌면 새 대화에서 만들어 둔 호스트 세션을 버린다.
              key={selectedSession?.id ?? 'new'}
              sessionId={selectedSession?.id ?? null}
              project={selectedProject}
              onSessionEstablished={onSessionEstablished}
              onNavigateToSession={onNavigateToSession}
            />
          )}

          {/* 채팅 화면은 세션 설정, 룸 화면은 룸 설정 단추를 여기에 그린다. */}
          <div id={SESSION_SETTINGS_SLOT_ID} className={cn('flex flex-shrink-0 items-center', activeTab !== 'chat' && 'hidden')} />

          {onToggleMediaLibrary && (
            <Button
              variant="ghost"
              size="sm"
              className={`h-7 w-7 flex-shrink-0 rounded-lg p-0 hover:bg-accent/80 hover:text-foreground ${mediaLibraryOpen ? 'text-foreground' : 'text-muted-foreground'
                }`}
              onClick={onToggleMediaLibrary}
              aria-pressed={mediaLibraryOpen}
              title={t('mediaLibrary.title')}
              aria-label={t('mediaLibrary.title')}
            >
              <Music className="h-4 w-4" />
            </Button>
          )}
        </div>

        {/*
          룸 화면이 참가자 줄을 여기에 그린다. 룸 화면은 다른 탭에서도 마운트된
          채 남아 있어, 자리를 없애지 않고 숨기기만 한다.
        */}
        <div
          id={ROOM_HEADER_SLOT_ID}
          className={cn('flex min-w-0 max-w-[60%] justify-end empty:hidden sm:max-w-none sm:flex-1 sm:empty:flex', activeTab !== 'chat' && 'hidden')}
        />

        <div className="-mr-3 min-w-0 flex-[1_1_6rem] sm:mr-0 sm:flex-[0_1_auto]">
          <div className="relative ml-auto w-fit max-w-full">
            {canScrollLeft && (
              <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-12 bg-gradient-to-r from-background via-background/90 to-transparent" />
            )}
            <div
              ref={scrollRef}
              onScroll={updateScrollState}
              className={cn(
                'scrollbar-hide max-w-full scroll-smooth overflow-x-auto overscroll-x-contain px-3 [-webkit-overflow-scrolling:touch]',
                hasOverflow ? 'sm:px-9' : 'sm:pl-3 sm:pr-0',
              )}
            >
              <WorkspaceTabs
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                sidePanel={sidePanel}
                shouldShowTasksTab={shouldShowTasksTab}
                shouldShowBrowserTab={shouldShowBrowserTab}
              />
            </div>
            {canScrollRight && (
              <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-12 bg-gradient-to-l from-background via-background/90 to-transparent" />
            )}

            {canScrollLeft && (
              <button
                type="button"
                onClick={() => scrollTabs(-1)}
                aria-label={t('navigation.scrollTabsLeft', { defaultValue: 'Scroll tabs left' })}
                className="absolute left-1 top-1/2 z-20 hidden h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md border border-border/70 bg-background/95 text-muted-foreground shadow-sm outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/60 sm:flex"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            {canScrollRight && (
              <button
                type="button"
                onClick={() => scrollTabs(1)}
                aria-label={t('navigation.scrollTabsRight', { defaultValue: 'Scroll tabs right' })}
                className="absolute right-1 top-1/2 z-20 hidden h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md border border-border/70 bg-background/95 text-muted-foreground shadow-sm outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/60 sm:flex"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
