import { useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { ArrowLeft, Maximize2, Minimize2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { cn } from '@/shared/utils';

const PREFERENCE_KEY = 'sidePanelWidths';
const DEFAULT_PERCENT = 50;
/** 왼쪽 대화와 패널이 각각 지키는 최소 폭(px). 대화가 이보다 좁으면 보내기 단추가 잘린다. */
const MIN_MAIN_WIDTH = 400;
const MIN_PANEL_WIDTH = 320;
const KEYBOARD_STEP_PERCENT = 5;

const readWidths = (): Record<string, unknown> => {
  const stored = readUserPreference<unknown>(PREFERENCE_KEY, null);
  return typeof stored === 'object' && stored !== null ? stored as Record<string, unknown> : {};
};

/** 저장된 폭(%). 화면마다 맞는 폭이 달라(파일은 좁게, 디자인은 넓게) 따로 기억한다. */
const readPercent = (panelId: string): number => {
  const stored = readWidths()[panelId];
  return typeof stored === 'number' && stored > 0 && stored < 100 ? stored : DEFAULT_PERCENT;
};

type WorkspaceSidePanelProps = {
  /** 지금 열린 화면. 폭을 이 이름으로 기억한다. */
  panelId: string;
  title: string;
  /** 바깥 에디터가 화면을 채우는 동안 내용을 내리지 않고 가리기만 한다. */
  isHidden: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onClose: () => void;
  /** 패널 안에서 파일을 열었을 때 목록으로 돌아간다. 그 밖에는 null. */
  onBack: (() => void) | null;
  children: ReactNode;
};

/**
 * Rendered by WorkspaceMain beside the chat to hold files, source control or a plugin.
 * 끄는 동안의 폭을 여기서만 들고 있어, 폭을 바꿔도 왼쪽 대화는 다시 렌더되지 않는다.
 */
export default function WorkspaceSidePanel({
  panelId,
  title,
  isHidden,
  isExpanded,
  onToggleExpand,
  onClose,
  onBack,
  children,
}: WorkspaceSidePanelProps) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  const readStoredPercent = () => readPercent(panelId);
  const storedPercent = useSyncExternalStore(subscribeToUserPreferences, readStoredPercent, readStoredPercent);
  // 경계선을 끄는 동안의 폭. 놓으면 저장하고 비운다.
  const [dragPercent, setDragPercent] = useState<number | null>(null);
  // 마지막 이동이 아직 렌더되지 않았어도 손을 뗀 그 자리를 저장하도록 같은 값을 들고 있는다.
  const latestDragRef = useRef<number | null>(null);
  const percent = dragPercent ?? storedPercent;

  /** 양쪽 최소 폭을 지키는 값으로 맞춘다. */
  const clampPercent = (value: number): number => {
    const containerWidth = panelRef.current?.parentElement?.clientWidth ?? 0;
    if (containerWidth <= 0) return Math.min(90, Math.max(10, value));
    const min = (MIN_PANEL_WIDTH / containerWidth) * 100;
    const max = 100 - (MIN_MAIN_WIDTH / containerWidth) * 100;
    return Math.max(min, Math.min(max, value));
  };

  const updateDrag = (value: number | null) => {
    latestDragRef.current = value;
    setDragPercent(value);
  };

  const savePercent = (value: number) => {
    writeUserPreference(PREFERENCE_KEY, { ...readWidths(), [panelId]: Math.round(value * 10) / 10 });
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // 포인터를 붙잡아 두면 플러그인의 iframe 위를 지나가도 끌기가 끊기지 않는다.
    event.currentTarget.setPointerCapture(event.pointerId);
    updateDrag(percent);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    const container = panel?.parentElement;
    if (latestDragRef.current === null || !panel || !container) return;
    // 패널 오른쪽에 미디어 패널이 더 있을 수 있어 패널 자신의 오른쪽 끝에서 잰다.
    const width = panel.getBoundingClientRect().right - event.clientX;
    updateDrag(clampPercent((width / container.clientWidth) * 100));
  };

  const finishDrag = () => {
    if (latestDragRef.current === null) return;
    savePercent(latestDragRef.current);
    updateDrag(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    savePercent(clampPercent(percent + direction * KEYBOARD_STEP_PERCENT));
  };

  const iconButtonClass = 'rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground';
  const expandLabel = t(isExpanded ? 'sidePanel.restore' : 'sidePanel.expand');

  return (
    <div
      ref={panelRef}
      data-testid="workspace-side-panel"
      className={cn(
        'relative flex min-h-0 flex-col border-l border-border',
        isExpanded ? 'min-w-0 flex-1' : 'shrink-0',
        isHidden && 'hidden',
      )}
      style={isExpanded ? undefined : {
        width: `${percent}%`,
        minWidth: MIN_PANEL_WIDTH,
        maxWidth: `max(${MIN_PANEL_WIDTH}px, calc(100% - ${MIN_MAIN_WIDTH}px))`,
      }}
    >
      {!isExpanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('sidePanel.resize')}
          aria-valuenow={Math.round(percent)}
          aria-valuemin={0}
          aria-valuemax={100}
          title={t('sidePanel.resize')}
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onLostPointerCapture={finishDrag}
          onDoubleClick={() => savePercent(DEFAULT_PERCENT)}
          onKeyDown={handleKeyDown}
          className={cn(
            'absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none outline-none transition-colors',
            'hover:bg-primary/40 focus-visible:bg-primary/40',
            dragPercent !== null && 'bg-primary/40',
          )}
        />
      )}

      <div className="flex flex-shrink-0 items-center justify-between border-b border-border/60 px-3 py-1.5">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {title}
          </button>
        ) : (
          <span className="truncate text-xs font-medium text-muted-foreground">{title}</span>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onToggleExpand}
            aria-label={expandLabel}
            title={expandLabel}
            className={iconButtonClass}
          >
            {isExpanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('buttons.close')}
            title={t('buttons.close')}
            className={iconButtonClass}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className={cn('flex min-h-0 flex-1 flex-col', dragPercent !== null && 'pointer-events-none select-none')}>
        {children}
      </div>
    </div>
  );
}
