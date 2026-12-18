import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import QuoteSelectionMenu from '@/modules/chat/transcript/QuoteSelectionMenu';

/**
 * 답변에서 고른 글은 선택 옆 도구 막대와, 고른 글 위 오른쪽 클릭 메뉴로 인용한다.
 * 오른쪽 클릭 메뉴는 브라우저 메뉴를 대신하므로, 열리지 말아야 할 경우(사용자
 * 차례, 선택 없음)가 특히 중요하다.
 */

const onQuoteInReply = vi.fn<(selectedText: string) => void>();
const onQuoteInNewSession = vi.fn<(selectedText: string) => void>();

// jsdom 은 배치를 하지 않으므로 범위와 대화 영역의 상자를 정해 준다.
const SELECTION_RECT = { left: 100, right: 300, top: 50, bottom: 70, width: 200, height: 20 } as DOMRect;
const TRANSCRIPT_RECT = { left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600 } as DOMRect;
const ON_SELECTION = { clientX: 150, clientY: 60 };

const REPLY_LABEL = '답장에 인용';
const NEW_SESSION_LABEL = '새 세션에서 인용';

const initialLanguage = i18n.language;

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

afterAll(async () => {
  await i18n.changeLanguage(initialLanguage);
});

function renderTranscript(withNewSession = true) {
  const containerRef = createRef<HTMLDivElement>();
  render(
    <div ref={containerRef}>
      <div className="chat-message assistant"><p data-testid="reply">케이블이 책상보다 짧습니다.</p></div>
      <div className="chat-message user"><p data-testid="own-turn">어느 걸 살까요?</p></div>
      <QuoteSelectionMenu
        containerRef={containerRef}
        onQuoteInReply={onQuoteInReply}
        onQuoteInNewSession={withNewSession ? onQuoteInNewSession : undefined}
      />
    </div>,
  );
  (containerRef.current as HTMLDivElement).getBoundingClientRect = () => TRANSCRIPT_RECT;
}

/** jsdom 에는 PointerEvent 가 없어 pointerType 을 직접 붙인다. */
const firePointer = (type: 'pointerdown' | 'pointerup', target: Element) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  return fireEvent(target, event);
};

// 요소를 assert 에 직접 넘기지 않는다. 실패 출력이 jsdom 문서를 통째로 훑는다.
const isShown = (role: 'toolbar' | 'menu'): boolean => screen.queryByRole(role) !== null;

/** 마우스로 끌어 고르고 놓는다. */
const selectWithMouse = (testId: string) => {
  const target = screen.getByTestId(testId);
  firePointer('pointerdown', target);
  window.getSelection()?.selectAllChildren(target);
  firePointer('pointerup', target);
  act(() => {
    vi.runOnlyPendingTimers();
  });
};

/** 브라우저가 보내는 순서대로의 오른쪽 클릭. 브라우저 메뉴가 열리게 두었는지 돌려준다. */
const rightClick = (target: HTMLElement) => {
  fireEvent.mouseDown(target, { button: 2, ...ON_SELECTION });
  return fireEvent.contextMenu(target, { button: 2, ...ON_SELECTION });
};

const toolbarLabels = () => within(screen.getByRole('toolbar')).getAllByRole('button').map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  onQuoteInReply.mockClear();
  onQuoteInNewSession.mockClear();
  Range.prototype.getClientRects = () => [SELECTION_RECT] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => SELECTION_RECT;
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.useRealTimers();
});

describe('QuoteSelectionMenu', () => {
  it('답변에서 고르면 두 인용 단추가 있는 막대가 뜨고, 누르면 고른 글을 넘긴다', () => {
    renderTranscript();
    selectWithMouse('reply');

    expect(toolbarLabels()).toEqual([REPLY_LABEL, NEW_SESSION_LABEL]);

    fireEvent.click(screen.getByText(REPLY_LABEL));
    expect(onQuoteInReply).toHaveBeenCalledWith('케이블이 책상보다 짧습니다.');
    expect(isShown('toolbar')).toBe(false);
    expect(window.getSelection()?.isCollapsed ?? true).toBe(true);
  });

  it('새 세션 인용 단추는 그 동작이 있을 때만 보인다', () => {
    renderTranscript(false);
    selectWithMouse('reply');

    expect(toolbarLabels()).toEqual([REPLY_LABEL]);
  });

  it('사용자 자신의 차례에서 고른 글에는 막대도 메뉴도 띄우지 않는다', () => {
    renderTranscript();
    selectWithMouse('own-turn');
    expect(isShown('toolbar')).toBe(false);

    const browserMenuAllowed = rightClick(screen.getByTestId('own-turn'));
    expect(browserMenuAllowed).toBe(true);
    expect(isShown('menu')).toBe(false);
  });

  it('고른 글 위 오른쪽 클릭은 브라우저 메뉴 대신 인용·복사 메뉴를 연다', () => {
    renderTranscript();
    selectWithMouse('reply');

    const browserMenuAllowed = rightClick(screen.getByTestId('reply'));
    expect(browserMenuAllowed).toBe(false);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent);
    expect(items).toEqual([REPLY_LABEL, NEW_SESSION_LABEL, '복사']);

    fireEvent.click(screen.getByRole('menuitem', { name: NEW_SESSION_LABEL }));
    expect(onQuoteInNewSession).toHaveBeenCalledWith('케이블이 책상보다 짧습니다.');
    expect(isShown('menu')).toBe(false);
  });

  it('선택이 없으면 오른쪽 클릭을 가로채지 않는다', () => {
    renderTranscript();
    expect(rightClick(screen.getByTestId('reply'))).toBe(true);
    expect(isShown('menu')).toBe(false);
  });

  it('Escape 로 닫은 막대는 선택이 바뀔 때까지 다시 뜨지 않는다', () => {
    renderTranscript();
    selectWithMouse('reply');
    expect(isShown('toolbar')).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(isShown('toolbar')).toBe(false);

    // 같은 선택을 다시 살펴도(스크롤 등) 돌아오지 않는다.
    fireEvent(document, new Event('selectionchange'));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(isShown('toolbar')).toBe(false);

    // 선택을 지웠다 다시 고르면 새 선택이므로 다시 뜬다.
    window.getSelection()?.removeAllRanges();
    fireEvent(document, new Event('selectionchange'));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    selectWithMouse('reply');
    expect(isShown('toolbar')).toBe(true);
  });
});
