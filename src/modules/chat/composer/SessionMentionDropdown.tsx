import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { SessionMentionController } from '@/modules/chat/hooks/useSessionMentions';

/**
 * 입력창에서 `#` 를 쳤을 때 뜨는 대화 목록. 제목은 첫 질문이라 `안녕` 처럼 겹치기
 * 쉬워 프로젝트 이름을 앞에 두고, 제공자·룸 여부를 함께 보여 준다. 일반 대화와 룸 입력창이 함께 쓴다.
 */
export default function SessionMentionDropdown({ controller }: { controller: SessionMentionController }) {
  const { t } = useTranslation('chat');
  const listRef = useRef<HTMLDivElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);

  // 키보드로 고른 항목이 보이게 한다.
  useEffect(() => {
    const list = listRef.current;
    const item = selectedRef.current;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) {
      list.scrollTop = item.offsetTop;
    } else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
    }
  }, [controller.selectedIndex]);

  if (!controller.isOpen) return null;

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={t('input.sessionMention.heading')}
      className="absolute bottom-full left-0 right-0 z-50 mb-2 max-h-72 overflow-y-auto rounded-xl border border-border/50 bg-card/95 shadow-lg backdrop-blur-md"
    >
      <div className="sticky top-0 border-b border-border/30 bg-card/95 px-4 py-1.5 text-xs text-muted-foreground">
        {t('input.sessionMention.heading')}
        <span className="ml-2 opacity-70">{t('input.sessionMention.hint')}</span>
      </div>
      {controller.candidates.length === 0 && controller.loading && (
        <div className="px-4 py-3 text-sm text-muted-foreground">{t('input.sessionMention.loading')}</div>
      )}
      {controller.candidates.map((target, index) => {
        const selected = index === controller.selectedIndex;
        return (
          <button
            key={target.sessionId}
            ref={selected ? selectedRef : undefined}
            type="button"
            role="option"
            aria-selected={selected}
            className={`flex w-full items-baseline gap-2 border-b border-border/30 px-4 py-2 text-left last:border-b-0 ${
              selected ? 'bg-primary/8 text-primary' : 'text-foreground hover:bg-accent/50'
            }`}
            onMouseDown={(event) => {
              // 입력창의 포커스와 커서를 잃지 않게 한다.
              event.preventDefault();
            }}
            onMouseEnter={() => controller.setSelectedIndex(index)}
            onClick={(event) => {
              event.preventDefault();
              controller.select(target);
            }}
          >
            <span className="max-w-[45%] shrink-0 truncate text-sm font-medium">
              {target.projectLabel || `#${target.shortId}`}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{target.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {target.provider}
              {target.isRoom ? ` · ${t('input.sessionMention.room')}` : ''}
            </span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">#{target.shortId}</span>
          </button>
        );
      })}
    </div>
  );
}
