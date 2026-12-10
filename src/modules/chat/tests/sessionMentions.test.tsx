import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { DragEvent, KeyboardEvent, RefObject } from 'react';
import { describe, it, vi } from 'vitest';

import type { SignalTarget } from '@/shared/types';
import {
  buildSessionMentionToken,
  filterSessionMentionTargets,
  findSessionMentionQuery,
  insertSessionMentionToken,
  readDraggedSession,
  SESSION_DRAG_MIME,
  shortSessionAddress,
} from '@/modules/chat/utils/sessionMentions';
import { useSessionMentions } from '@/modules/chat/hooks/useSessionMentions';

const TARGETS: SignalTarget[] = [
  { sessionId: 'aaaa-1111-0000-4c3bd832', shortId: '4c3bd832', title: '로이', projectName: 'graphio-probe-rca', projectPath: '/p/graphio-probe-rca', provider: 'codex', isRoom: false, updatedAt: '2026-12-09T14:00:00Z' },
  { sessionId: 'bbbb-2222-0000-a104bd65', shortId: 'a104bd65', title: '베라', projectName: 'graphio-probe-rca', projectPath: '/p/graphio-probe-rca', provider: 'claude', isRoom: false, updatedAt: '2026-12-09T15:00:00Z' },
  { sessionId: 'cccc-3333-0000-070fae16', shortId: '070fae16', title: '시나리오 지옥', projectName: 'graphio-probe-rca', projectPath: '/p/graphio-probe-rca', provider: 'claude', isRoom: true, updatedAt: '2026-12-09T13:00:00Z' },
  { sessionId: 'dddd-4444-0000-6a111bfb', shortId: '6a111bfb', title: '지금 대화', projectName: 'ai-cli', projectPath: '/p/ai-cli', provider: 'claude', isRoom: false, updatedAt: '2026-12-09T16:00:00Z' },
];

vi.mock('@/shared/api', () => ({
  api: {
    scheduledMessages: {
      targets: vi.fn(async () => ({ json: async () => ({ data: TARGETS }) })),
    },
  },
}));

describe('# 대화 고르기 — 순수 함수', () => {
  it('줄 시작이나 공백 뒤의 # 만 열고, # 뒤에 공백이 오면 닫는다', () => {
    assert.deepEqual(findSessionMentionQuery('#로', 2), { start: 0, query: '로' });
    assert.deepEqual(findSessionMentionQuery('이거 #베', 5), { start: 3, query: '베' });
    assert.equal(findSessionMentionQuery('이슈#12', 5), null);
    assert.equal(findSessionMentionQuery('# 제목', 6), null);
    assert.equal(findSessionMentionQuery('## 제목', 2), null);
    assert.equal(findSessionMentionQuery('글 없음', 4), null);
  });

  it('제목·프로젝트·번호로 거르고, 최근 대화부터, 지금 대화는 뺀다', () => {
    const all = filterSessionMentionTargets(TARGETS, '', 'dddd-4444-0000-6a111bfb');
    assert.deepEqual(all.map((target) => target.title), ['베라', '로이', '시나리오 지옥']);
    assert.deepEqual(filterSessionMentionTargets(TARGETS, '로이', null).map((target) => target.shortId), ['4c3bd832']);
    assert.deepEqual(filterSessionMentionTargets(TARGETS, 'a104', null).map((target) => target.title), ['베라']);
    assert.equal(filterSessionMentionTargets(TARGETS, 'ai-cli', null).length, 1);
  });

  it('토큰은 @제목(#번호), 제목이 없으면 @#번호 이고, 괄호·줄바꿈은 다듬는다', () => {
    assert.equal(buildSessionMentionToken({ title: '로이', shortId: '4c3bd832' }), '@로이(#4c3bd832)');
    assert.equal(buildSessionMentionToken({ title: '', shortId: '4c3bd832' }), '@#4c3bd832');
    assert.equal(buildSessionMentionToken({ title: 'a (b)\nc', shortId: '1' }), '@a b c(#1)');
  });

  it('토큰을 넣으면 뒤에 공백을 두고 커서를 그 뒤로 옮긴다', () => {
    assert.deepEqual(insertSessionMentionToken('#로 확인해', 0, 2, '@로이(#4c3bd832)'), {
      text: '@로이(#4c3bd832) 확인해',
      caret: '@로이(#4c3bd832) '.length,
    });
    // 앞 단어와 붙지 않게 공백을 넣는다.
    assert.equal(insertSessionMentionToken('부탁', 2, 2, '@#1').text, '부탁 @#1 ');
  });

  it('끌어온 자료가 대화일 때만 읽는다', () => {
    const transfer = (types: string[], data: string) => ({ types, getData: () => data }) as unknown as DataTransfer;
    assert.equal(readDraggedSession(transfer(['Files'], '')), null);
    assert.deepEqual(
      readDraggedSession(transfer([SESSION_DRAG_MIME], JSON.stringify({ sessionId: 'x-4c3bd832', title: '로이' }))),
      { sessionId: 'x-4c3bd832', shortId: shortSessionAddress('x-4c3bd832'), title: '로이', projectName: '' },
    );
    assert.equal(readDraggedSession(transfer([SESSION_DRAG_MIME], '{깨진')), null);
  });
});

const keyEvent = (key: string) => {
  let prevented = false;
  return {
    event: { key, nativeEvent: { isComposing: false }, preventDefault: () => { prevented = true; } } as unknown as KeyboardEvent<HTMLTextAreaElement>,
    prevented: () => prevented,
  };
};

function setUp(initial: string) {
  const textareaRef = { current: null } as RefObject<HTMLTextAreaElement>;
  return renderHook(() => {
    const [input, setInput] = useState(initial);
    const mentions = useSessionMentions({ input, setInput, textareaRef, currentSessionId: 'dddd-4444-0000-6a111bfb' });
    return { input, ...mentions };
  });
}

describe('# 대화 고르기 — 훅', () => {
  it('# 를 치면 목록이 열리고, ↓·Enter 로 고르면 토큰이 들어간다', async () => {
    const { result } = setUp('#');
    act(() => result.current.setSessionMentionCursor(1));
    await waitFor(() => assert.equal(result.current.sessionMention.candidates.length, 3));
    assert.equal(result.current.sessionMention.isOpen, true);

    const down = keyEvent('ArrowDown');
    act(() => { result.current.handleSessionMentionKeyDown(down.event); });
    assert.equal(down.prevented(), true);
    assert.equal(result.current.sessionMention.selectedIndex, 1);

    act(() => { result.current.handleSessionMentionKeyDown(keyEvent('Enter').event); });
    assert.equal(result.current.input, '@로이(#4c3bd832) ');
    assert.equal(result.current.sessionMention.isOpen, false);
  });

  it('Esc 로 닫으면 글을 더 쓰기 전까지 다시 열리지 않는다', async () => {
    const { result } = setUp('#베');
    act(() => result.current.setSessionMentionCursor(2));
    await waitFor(() => assert.equal(result.current.sessionMention.isOpen, true));
    act(() => { result.current.handleSessionMentionKeyDown(keyEvent('Escape').event); });
    assert.equal(result.current.sessionMention.isOpen, false);
    // 열려 있지 않으면 키를 가져가지 않는다(보내기 Enter 는 입력창 몫).
    assert.equal(result.current.handleSessionMentionKeyDown(keyEvent('Enter').event), false);
  });

  it('사이드바에서 끌어온 대화를 놓으면 끝에 토큰이 들어가고, 파일 끌기는 건드리지 않는다', () => {
    const { result } = setUp('이거 봐줘');
    const dropEvent = (types: string[], data: string) => {
      let prevented = false;
      return {
        event: {
          dataTransfer: { types, getData: () => data },
          currentTarget: { selectionStart: 0, selectionEnd: 0 },
          preventDefault: () => { prevented = true; },
          stopPropagation: () => undefined,
        } as unknown as DragEvent<HTMLTextAreaElement>,
        prevented: () => prevented,
      };
    };
    const files = dropEvent(['Files'], '');
    let handled = true;
    act(() => { handled = result.current.sessionMention.handleDrop(files.event); });
    assert.equal(handled, false);
    assert.equal(files.prevented(), false);

    const session = dropEvent([SESSION_DRAG_MIME], JSON.stringify({ sessionId: 'x', shortId: 'a104bd65', title: '베라', projectName: 'graphio-probe-rca' }));
    act(() => { result.current.sessionMention.handleDrop(session.event); });
    assert.equal(session.prevented(), true);
    assert.equal(result.current.input, '이거 봐줘 @베라(#a104bd65) ');
  });
});
