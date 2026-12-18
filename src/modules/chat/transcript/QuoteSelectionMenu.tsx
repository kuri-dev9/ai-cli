import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { CopyIcon, MessageSquarePlusIcon, TextQuoteIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { copyTextToClipboard } from '@/shared/utils';

/** 메뉴와 창 가장자리 사이에 남기는 틈. */
const VIEWPORT_PADDING_PX = 8;

/** 오른쪽 클릭이 고른 글 위로 인정되는 바깥 여유. */
const SELECTION_HIT_SLOP_PX = 3;

/** 고른 글과 그 도구 막대 사이의 틈(마우스). */
const TOOLBAR_GAP_PX = 8;

/**
 * 손가락으로 고른 글 아래의 틈. 선택 손잡이가 마지막 줄 아래로 늘어지므로
 * 마우스보다 넓게 두어 손잡이를 가리지 않는다.
 */
const TOUCH_TOOLBAR_GAP_PX = 32;

/**
 * 손가락으로 고른 글 위에 막대를 둘 때 비워 두는 높이. 휴대폰의 복사·전체
 * 선택 막대가 선택 바로 위에 뜨므로 그보다 위에 둔다.
 */
const TOUCH_TOOLBAR_CLEARANCE_ABOVE_PX = 64;

/**
 * 마우스 놓기처럼 끝을 알려 주는 신호가 없을 때, 선택이 이만큼 그대로 있어야
 * 막대를 띄운다. 손잡이를 끌거나 키보드로 늘리는 동안은 선택이 계속 바뀐다.
 */
const SELECTION_SETTLE_MS = 250;

/**
 * 막대를 누른 뒤 선택이 사라져도 막대를 남겨 두는 시간. 휴대폰에서는 단추를
 * 누르는 탭이 선택을 먼저 지우고 click 이 나중에 온다.
 */
const TOOLBAR_PRESS_GRACE_MS = 400;

type QuoteSelectionMenuProps = {
  /** 대화 스크롤 영역. 이 안에서 고른 글만 인용할 수 있다. */
  containerRef: RefObject<HTMLElement>;
  onQuoteInReply: (selectedText: string) => void;
  /** 여기서 새 세션을 열 수 없으면 비워 둔다. 그러면 그 항목이 사라진다. */
  onQuoteInNewSession?: (selectedText: string) => void;
};

type MenuAction = {
  key: string;
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  showDividerBefore?: boolean;
};

/** 고른 글이 화면 어디에 있는지. 막대는 이것을 기준으로 놓인다. */
type SelectionAnchor = {
  /** 첫 줄의 시작. 마우스 선택의 막대는 이 위에 놓인다. */
  firstLineLeft: number;
  firstLineTop: number;
  /** 선택 전체. 손가락 선택의 막대는 이 아래 가운데에 놓인다. */
  left: number;
  right: number;
  bottom: number;
  /** 대화에서 보이는 부분. 막대는 이 안에 머문다. */
  limitTop: number;
  limitBottom: number;
  /** 손가락·펜으로 골랐는지. 그렇다면 시스템 선택 막대가 위에 있다. */
  byTouch: boolean;
};

type OpenMenu =
  | { kind: 'context'; text: string; x: number; y: number }
  | { kind: 'selection'; text: string; anchor: SelectionAnchor };

/** 지금 고른 범위. 없으면 null. */
function readSelectedRange(): Range | null {
  const selection = window.getSelection();
  return selection && !selection.isCollapsed && selection.rangeCount > 0
    ? selection.getRangeAt(0).cloneRange()
    : null;
}

// 글이 아니라 위치로 비교한다. 입력칸에 포커스가 있으면 어떤 브라우저는 그
// 칸의 선택을 고른 글로 알려 준다.
const isSameRange = (first: Range, second: Range): boolean => (
  first.startContainer === second.startContainer
  && first.startOffset === second.startOffset
  && first.endContainer === second.endContainer
  && first.endOffset === second.endOffset
);

/**
 * 인용할 수 있는 선택이면 그 글을 돌려준다: 이 대화 안, 에이전트가 한 말에서
 * 시작한 선택이어야 한다. 사용자 자신의 차례에서 시작한 선택은 에이전트의
 * 인용이 아니고, 대화 밖의 선택은 우리 것이 아니다.
 */
function readQuotableSelection(container: HTMLElement): { text: string; range: Range } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }

  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) {
    return null;
  }

  const startElement = range.startContainer instanceof Element
    ? range.startContainer
    : range.startContainer.parentElement;
  const message = startElement?.closest('.chat-message');
  if (!message || message.classList.contains('user') || !container.contains(message)) {
    return null;
  }

  const text = selection.toString().trim();
  return text ? { text, range } : null;
}

const isPointOnRange = (range: Range, clientX: number, clientY: number): boolean => (
  Array.from(range.getClientRects()).some((rect) => (
    clientX >= rect.left - SELECTION_HIT_SLOP_PX
    && clientX <= rect.right + SELECTION_HIT_SLOP_PX
    && clientY >= rect.top - SELECTION_HIT_SLOP_PX
    && clientY <= rect.bottom + SELECTION_HIT_SLOP_PX
  ))
);

/**
 * 선택이 화면 어디에 있는지. 대화 밖으로 스크롤됐거나 대화가 아예 보이지 않아
 * 막대를 둘 곳이 없으면 null.
 */
function readSelectionAnchor(range: Range, container: HTMLElement, byTouch: boolean): SelectionAnchor | null {
  const box = range.getBoundingClientRect();
  const limits = container.getBoundingClientRect();
  const isLaidOut = box.width > 0 || box.height > 0;
  if (!isLaidOut || box.bottom < limits.top || box.top > limits.bottom) {
    return null;
  }

  const firstLine = Array.from(range.getClientRects()).find((rect) => rect.width > 0 && rect.height > 0) ?? box;
  return {
    firstLineLeft: firstLine.left,
    firstLineTop: firstLine.top,
    left: box.left,
    right: box.right,
    bottom: box.bottom,
    limitTop: limits.top,
    limitBottom: limits.bottom,
    byTouch,
  };
}

const isSameAnchor = (first: SelectionAnchor, second: SelectionAnchor): boolean => (
  (Object.keys(first) as Array<keyof SelectionAnchor>).every((key) => first[key] === second[key])
);

/**
 * Used by chat's ChatInterface and (through the chat barrel) the rooms module's
 * RoomInterface: 답변에서 고른 글에 대한 동작(이 세션에 인용, 새 세션에 인용)을 띄운다.
 *
 * 두 길로 띄운다. 마우스·키보드·터치로 고르면 선택 옆에 도구 막대가 뜨고,
 * 고른 글 위에서 오른쪽 클릭하면 브라우저 메뉴 대신 같은 동작과 복사가 있는
 * 메뉴가 뜬다.
 *
 * 브라우저 메뉴는 이미 고른 글 위의 오른쪽 클릭일 때만 바꾼다. 선택이 없거나,
 * 옆을 눌렀거나, 사용자 차례이거나, Shift 를 누른 채면 원래 메뉴가 뜬다.
 * 휴대폰에서는 시스템 것을 바꾸지 않는다. 시스템 선택 막대에 복사 등이 그대로
 * 있고, 우리 막대는 그것을 피해 선택 아래에 놓인다.
 */
export default function QuoteSelectionMenu({
  containerRef,
  onQuoteInReply,
  onQuoteInNewSession,
}: QuoteSelectionMenuProps) {
  const { t } = useTranslation('chat');
  // 지금 열린 것(선택 옆 막대 또는 오른쪽 클릭 메뉴)과 그것이 다룰 글. 열 때
  // 글을 잡아 두는 것은, 항목을 누를 즈음엔 선택이 사라지는 브라우저가 있어서다.
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 메뉴를 여는 누름이 시작될 때 골라져 있던 범위. 마우스 누름이 아니면(메뉴 키)
  // null. macOS 는 오른쪽 클릭 아래 낱말을 메뉴 이벤트 전에 고르므로, 이것
  // 없이는 아무 낱말 위 오른쪽 클릭도 인용할 선택처럼 보인다.
  const contextPressRef = useRef<{ selectedRange: Range | null } | null>(null);
  // 마지막으로 누른 포인터 종류. 손가락 선택은 막대를 아래에 두고, 길게 누르기가
  // 시스템 선택 막대 위에 오른쪽 클릭 메뉴를 띄우지 않게 한다.
  const lastPointerTypeRef = useRef('mouse');
  // 막대 밖에서 마우스 단추를 누르고 있는 동안 true. 아직 선택을 끌고 있으니
  // 막대는 놓을 때까지 기다린다.
  const isSelectingWithMouseRef = useRef(false);
  // 막대를 누른 때부터 끝난 직후까지 true. TOOLBAR_PRESS_GRACE_MS 참고.
  const isPressingToolbarRef = useRef(false);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 기다리는 동기화가 지연 없이 요청된 것이면 true.
  const isImmediateSyncPendingRef = useRef(false);
  // Escape 로 닫은 선택의 글. 다른 것을 고를 때까지 둔다. 선택 자체는 닫은
  // 뒤에도 남아 있어서, 스크롤이나 이미 오던 동기화가 막대를 곧바로 되살린다.
  const dismissedTextRef = useRef<string | null>(null);

  const closeMenu = useCallback(() => setMenu(null), []);

  // 막대를 지금 선택에 맞춘다: 인용할 수 있으면 띄우고, 선택이 움직였으면 옮기고,
  // 아니면 치운다. 열린 오른쪽 클릭 메뉴는 그 나름의 규칙으로 닫히므로 두고 본다.
  const syncSelectionToolbar = useCallback(() => {
    const container = containerRef.current;
    if (!container || isSelectingWithMouseRef.current || isPressingToolbarRef.current) {
      return;
    }

    const selected = readQuotableSelection(container);
    if (selected?.text !== dismissedTextRef.current) {
      dismissedTextRef.current = null;
    }
    const isDismissed = selected?.text === dismissedTextRef.current;
    const anchor = selected
      ? readSelectionAnchor(selected.range, container, lastPointerTypeRef.current !== 'mouse')
      : null;

    setMenu((current) => {
      if (current?.kind === 'context') {
        return current;
      }
      if (!selected || !anchor || isDismissed) {
        return null;
      }
      if (current && current.text === selected.text && isSameAnchor(current.anchor, anchor)) {
        return current;
      }
      return { kind: 'selection', text: selected.text, anchor };
    });
  }, [containerRef]);

  const scheduleToolbarSync = useCallback((delayMs: number) => {
    // 곧 돌 동기화를 더 느린 요청이 뒤로 미루지 않는다. 마우스를 놓아 막대를
    // 요청한 직후에 브라우저가 선택의 마지막 변화를 알려 오는데, 그때 다시
    // 기다리면 막대가 괜히 늦게 뜬다. 기다리던 동기화는 돌 때의 선택을 읽는다.
    if (settleTimerRef.current !== null && isImmediateSyncPendingRef.current && delayMs > 0) {
      return;
    }
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current);
    }
    isImmediateSyncPendingRef.current = delayMs === 0;
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      isImmediateSyncPendingRef.current = false;
      syncSelectionToolbar();
    }, delayMs);
  }, [syncSelectionToolbar]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return undefined;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) {
        isPressingToolbarRef.current = true;
        return;
      }
      const pointerType = event.pointerType || 'mouse';
      lastPointerTypeRef.current = pointerType;
      isSelectingWithMouseRef.current = pointerType === 'mouse';
    };

    const handlePointerEnd = () => {
      if (isPressingToolbarRef.current) {
        // 조금 더 붙잡아 두어, 탭이 선택을 지웠더라도 이어 오는 click 이 막대를 찾게 한다.
        setTimeout(() => {
          isPressingToolbarRef.current = false;
          syncSelectionToolbar();
        }, TOOLBAR_PRESS_GRACE_MS);
        return;
      }
      if (isSelectingWithMouseRef.current) {
        isSelectingWithMouseRef.current = false;
        // 놓기가 선택에 반영된 다음에 읽는다.
        scheduleToolbarSync(0);
      }
    };

    const handleSelectionChange = () => {
      if (isPressingToolbarRef.current) {
        return;
      }
      // 더는 고른 글이 아닌 막대는 바로 치우고, 새 선택의 막대는 선택이 멈출 때까지 기다린다.
      const selectedText = readQuotableSelection(container)?.text;
      if (selectedText !== dismissedTextRef.current) {
        dismissedTextRef.current = null;
      }
      setMenu((current) => (
        current?.kind === 'selection' && current.text !== selectedText ? null : current
      ));
      if (!isSelectingWithMouseRef.current) {
        scheduleToolbarSync(SELECTION_SETTLE_MS);
      }
    };

    // 대화가 스크롤되면 막대가 글을 따라가고, 글이 화면 밖으로 나가면 사라진다.
    let scrollFrame: number | null = null;
    const handleReposition = () => {
      if (scrollFrame !== null) {
        return;
      }
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = null;
        syncSelectionToolbar();
      });
    };

    const handleMouseDown = (event: MouseEvent) => {
      // Ctrl-클릭은 macOS 에서 메뉴를 여는 또 다른 방법이다.
      const opensContextMenu = event.button === 2 || (event.button === 0 && event.ctrlKey);
      contextPressRef.current = opensContextMenu ? { selectedRange: readSelectedRange() } : null;
    };

    const handleContextMenu = (event: MouseEvent) => {
      const contextPress = contextPressRef.current;
      contextPressRef.current = null;
      // 휴대폰은 길게 눌러 이 이벤트를 보내는데, 원하는 것은 시스템 선택 막대다.
      if (event.shiftKey || lastPointerTypeRef.current !== 'mouse') {
        return;
      }

      const selected = readQuotableSelection(container);
      if (!selected) {
        return;
      }
      if (contextPress) {
        const wasSelectedBeforePress = contextPress.selectedRange !== null
          && isSameRange(contextPress.selectedRange, selected.range);
        if (!wasSelectedBeforePress || !isPointOnRange(selected.range, event.clientX, event.clientY)) {
          return;
        }
      }

      event.preventDefault();
      setMenu({ kind: 'context', text: selected.text, x: event.clientX, y: event.clientY });
    };

    // 캡처 단계: 브라우저가 누름을 처리하기 전에 읽어야 한다.
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('pointerup', handlePointerEnd, true);
    document.addEventListener('pointercancel', handlePointerEnd, true);
    document.addEventListener('selectionchange', handleSelectionChange);
    container.addEventListener('scroll', handleReposition, { passive: true });
    window.addEventListener('resize', handleReposition);
    container.addEventListener('mousedown', handleMouseDown, true);
    container.addEventListener('contextmenu', handleContextMenu);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('pointerup', handlePointerEnd, true);
      document.removeEventListener('pointercancel', handlePointerEnd, true);
      document.removeEventListener('selectionchange', handleSelectionChange);
      container.removeEventListener('scroll', handleReposition);
      window.removeEventListener('resize', handleReposition);
      container.removeEventListener('mousedown', handleMouseDown, true);
      container.removeEventListener('contextmenu', handleContextMenu);
      if (scrollFrame !== null) {
        window.cancelAnimationFrame(scrollFrame);
      }
      if (settleTimerRef.current !== null) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
        isImmediateSyncPendingRef.current = false;
      }
    };
  }, [containerRef, scheduleToolbarSync, syncSelectionToolbar]);

  const openKind = menu?.kind;
  const openText = menu?.text;
  useEffect(() => {
    if (!openKind) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dismissedTextRef.current = openText ?? null;
        closeMenu();
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        return;
      }

      const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      if (items.length === 0) {
        return;
      }
      event.preventDefault();
      const currentIndex = items.indexOf(document.activeElement as HTMLElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      // 메뉴 밖에서는 아래 키가 첫 항목, 위 키가 마지막 항목으로 간다.
      const nextIndex = currentIndex < 0
        ? (step === 1 ? 0 : items.length - 1)
        : (currentIndex + step + items.length) % items.length;
      items[nextIndex].focus();
    };

    document.addEventListener('keydown', handleKeyDown);
    // 막대는 이것으로 충분하다. 선택과 함께 오가니까.
    if (openKind !== 'context') {
      return () => document.removeEventListener('keydown', handleKeyDown);
    }

    const handleOutsideMouseDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        closeMenu();
      }
    };

    // 사용자가 스크롤할 때만 메뉴를 닫는다. 답이 흘러 들어오는 동안 대화가
    // 스스로 스크롤되는데, `scroll` 마다 닫으면 메뉴를 쓸 틈이 없다.
    document.addEventListener('mousedown', handleOutsideMouseDown);
    document.addEventListener('wheel', closeMenu, { passive: true });
    document.addEventListener('touchmove', closeMenu, { passive: true });
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleOutsideMouseDown);
      document.removeEventListener('wheel', closeMenu);
      document.removeEventListener('touchmove', closeMenu);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('blur', closeMenu);
    };
  }, [closeMenu, openKind, openText]);

  // 칠하기 전에 실제 크기로 자리를 잡아, 엉뚱한 자리에 먼저 보이지 않게 한다.
  // 메뉴는 포인터 자리에서 열린다. 막대는 마우스면 첫 줄 위, 손가락이면 선택
  // 아래에 두고, 그쪽에 자리가 없으면 반대쪽으로 간다. 둘 다 창 안에 머문다.
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) {
      return;
    }
    const { width, height } = element.getBoundingClientRect();

    let left: number;
    let top: number;
    if (menu.kind === 'context') {
      left = menu.x;
      top = menu.y;
    } else {
      const { anchor } = menu;
      const highestTop = Math.max(anchor.limitTop, VIEWPORT_PADDING_PX);
      const lowestTop = anchor.limitBottom - height - VIEWPORT_PADDING_PX;
      const gapAbove = anchor.byTouch ? TOUCH_TOOLBAR_CLEARANCE_ABOVE_PX : TOOLBAR_GAP_PX;
      const gapBelow = anchor.byTouch ? TOUCH_TOOLBAR_GAP_PX : TOOLBAR_GAP_PX;
      const topAbove = anchor.firstLineTop - height - gapAbove;
      const topBelow = anchor.bottom + gapBelow;
      const fitsAbove = topAbove >= highestTop;
      const fitsBelow = topBelow <= lowestTop;

      const goesBelow = anchor.byTouch ? fitsBelow || !fitsAbove : !fitsAbove;
      left = anchor.byTouch ? (anchor.left + anchor.right - width) / 2 : anchor.firstLineLeft;
      // 선택이 대화를 꽉 채워 양쪽에 자리가 없으면 아래 가장자리, 마지막 줄 위에 둔다.
      top = goesBelow ? Math.min(topBelow, lowestTop) : topAbove;
    }

    left = Math.min(left, window.innerWidth - width - VIEWPORT_PADDING_PX);
    top = Math.min(top, window.innerHeight - height - VIEWPORT_PADDING_PX);
    element.style.left = `${Math.max(VIEWPORT_PADDING_PX, left)}px`;
    element.style.top = `${Math.max(VIEWPORT_PADDING_PX, top)}px`;
  }, [menu]);

  if (!menu) {
    return null;
  }

  const runAndClose = (action: MenuAction) => () => {
    action.onSelect();
    isPressingToolbarRef.current = false;
    closeMenu();
  };

  // 인용이 입력창으로 갔으니, 원문 선택을 남겨 두면 아직 무언가 고른 것처럼 보인다.
  const quoteAndClearSelection = (quote: (selectedText: string) => void) => () => {
    quote(menu.text);
    window.getSelection()?.removeAllRanges();
  };

  const quoteActions: MenuAction[] = [
    {
      key: 'reply',
      label: t('quote.reply'),
      icon: TextQuoteIcon,
      onSelect: quoteAndClearSelection(onQuoteInReply),
    },
    ...(onQuoteInNewSession ? [{
      key: 'newSession',
      label: t('quote.replyInNewSession'),
      icon: MessageSquarePlusIcon,
      onSelect: quoteAndClearSelection(onQuoteInNewSession),
    }] : []),
  ];

  if (menu.kind === 'selection') {
    return createPortal(
      <div
        ref={menuRef}
        role="toolbar"
        aria-label={t('quote.menuLabel')}
        style={{ position: 'fixed', left: 0, top: 0, zIndex: 9999 }}
        // 좁은 화면에서는 밖으로 넘치지 않고 두 줄로 접힌다.
        className="animate-in fade-in-0 zoom-in-95 flex max-w-[calc(100vw-16px)] flex-wrap items-center gap-0.5 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        // 단추를 누르는 동안 선택이 풀리지 않게 한다.
        onMouseDown={(event) => event.preventDefault()}
      >
        {quoteActions.map((action) => (
          <button
            key={action.key}
            type="button"
            onClick={runAndClose(action)}
            className="flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm transition-colors hover:bg-accent focus:bg-accent focus:outline-none"
          >
            <action.icon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
            <span>{action.label}</span>
          </button>
        ))}
      </div>,
      document.body,
    );
  }

  const menuActions: MenuAction[] = [
    ...quoteActions,
    {
      // 대신하는 브라우저 메뉴에 있던 복사를 여기에도 둔다.
      key: 'copy',
      label: t('quote.copy'),
      icon: CopyIcon,
      onSelect: () => {
        void copyTextToClipboard(menu.text);
      },
      showDividerBefore: true,
    },
  ];

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('quote.menuLabel')}
      style={{ position: 'fixed', left: 0, top: 0, zIndex: 9999 }}
      className="animate-in fade-in-0 zoom-in-95 min-w-[200px] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      // 항목을 누르는 동안 선택이 풀리지 않게 한다.
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {menuActions.map((action) => (
        <div key={action.key}>
          {action.showDividerBefore && <div className="mx-2 my-1 h-px bg-border" />}
          <button
            type="button"
            role="menuitem"
            onClick={runAndClose(action)}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus:bg-accent focus:outline-none"
          >
            <action.icon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
            <span className="flex-1">{action.label}</span>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
