import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { Project, RoomDetail, ServerEvent } from '@/shared/types';
import type * as ApiModule from '@/shared/api';

const listeners = new Set<(event: ServerEvent) => void>();
// Room calls the composer and the settings strip make, recorded for the assertions.
const roomCalls: Array<{ name: string; args: unknown[] }> = [];
const sentFrames: unknown[] = [];

vi.mock('@/shared/context/WebSocketContext', () => ({
  useWebSocket: () => ({
    subscribe: (listener: (event: ServerEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendMessage: (frame: unknown) => sentFrames.push(frame),
  }),
}));

const roomDetail: RoomDetail = {
  room: {
    roomId: 'room-1',
    hostSessionId: 'host-session',
    projectPath: '/tmp/project',
    permissionMode: 'ask',
    maxAutoTurns: 6,
    splitWork: true,
    discussion: true,
    hostLed: false,
    autoCompact: true,
    autoCompactEveryTurns: 0,
    autoCompactTokens: 0,
    notifyTelegram: false,
    createdAt: '2026-10-25T00:00:00.000Z',
  },
  participants: [
    { participantId: 'p-host', roomId: 'room-1', sessionId: 'host-session', provider: 'claude', model: null, effort: null, claudeAccountId: null, displayName: '설계자', roleName: '설계', rolePrompt: '', persona: '', status: 'active', position: 0, isHost: true, isOrigin: true, permissionMode: 'ask' },
    { participantId: 'p-rev', roomId: 'room-1', sessionId: 'rev-session', provider: 'codex', model: null, effort: null, claudeAccountId: null, displayName: '리뷰어', roleName: '리뷰', rolePrompt: '', persona: '', status: 'active', position: 1, isHost: false, isOrigin: false, permissionMode: 'ask' },
  ],
  formerParticipants: [],
  messages: [
    { id: 1, roomId: 'room-1', speaker: 'user', text: '로그인 화면 설계해줘', status: 'complete', sessionId: null, attachments: [], finalText: null, handoff: null, turnKind: null, task: null, createdAt: '2026-10-25T00:00:01.000Z' },
    {
      id: 2, roomId: 'room-1', speaker: 'p-host', text: '화면 구조를 살펴보는 중이에요\n\n설계안입니다\n@리뷰어', status: 'complete', sessionId: 'host-session',
      attachments: [], finalText: '설계안입니다\n@리뷰어', handoff: { kind: 'mention', participantId: 'p-rev' }, turnKind: 'reply', task: null, createdAt: '2026-10-25T00:00:02.000Z',
    },
  ],
  state: {
    status: 'idle', activeParticipantId: null, activeSessionId: null, activeParticipantIds: [], activeSessionIds: [], phase: 'idle',
    turnCount: 1, maxAutoTurns: 6, pendingUserMessage: false,
  },
};

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  const ok = (data: unknown) => Promise.resolve(new Response(JSON.stringify({ success: true, data }), { status: 200 }));
  return {
    ...actual,
    api: {
      ...actual.api,
      scheduledMessages: {
        ...actual.api.scheduledMessages,
        list: () => ok([{
          id: '3f2a9c1e-0000-4000-8000-000000000000', sessionId: 'host-session', content: '@리뷰어 다시 보기',
          options: {}, scheduledFor: new Date(Date.now() + 20 * 60_000).toISOString(), status: 'pending', failureReason: null, createdAt: '',
        }]),
      },
      rooms: {
        ...actual.api.rooms,
        list: () => ok({ rooms: [] }),
        bySession: () => ok(roomDetail),
        get: () => ok(roomDetail),
        postMessage: (...args: unknown[]) => {
          roomCalls.push({ name: 'postMessage', args });
          return ok({});
        },
        updateParticipant: (...args: unknown[]) => {
          roomCalls.push({ name: 'updateParticipant', args });
          return ok(roomDetail);
        },
        removeParticipant: (...args: unknown[]) => {
          roomCalls.push({ name: 'removeParticipant', args });
          return ok(roomDetail);
        },
        interrupt: (...args: unknown[]) => {
          roomCalls.push({ name: 'interrupt', args });
          return ok({});
        },
        cancelPendingMessage: (...args: unknown[]) => {
          roomCalls.push({ name: 'cancelPendingMessage', args });
          return ok({});
        },
        update: (...args: unknown[]) => {
          roomCalls.push({ name: 'update', args });
          return ok(roomDetail);
        },
      },
    },
  };
});

const project = { projectId: 'project-1', displayName: 'Project', path: '/tmp/project' } as unknown as Project;
const initialLanguage = i18n.language;

beforeAll(async () => {
  await i18n.changeLanguage('ko');
  // Everything else the composer loads (models, commands, drafts, usage) answers empty.
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ success: true, data: null }), { status: 200 })));
});

afterAll(async () => {
  await i18n.changeLanguage(initialLanguage);
  vi.unstubAllGlobals();
});

const renderRoom = async () => {
  const { RoomInterface } = await import('@/modules/rooms');
  render(React.createElement(
    UiPreferencesProvider,
    null,
    React.createElement(RoomInterface, {
      hostSessionId: 'host-session',
      hostSession: { id: 'host-session', __provider: 'claude' },
      selectedProject: project,
    }),
  ));
  await waitFor(() => expect(screen.getByText('설계안입니다')).toBeTruthy());
};

const emit = (event: ServerEvent) => {
  act(() => {
    for (const listener of listeners) listener(event);
  });
};

describe('RoomInterface', () => {
  it('renders the timeline with speaker badges, then streams the active participant live', async () => {
    const { RoomInterface } = await import('@/modules/rooms');
    render(React.createElement(
      UiPreferencesProvider,
      null,
      React.createElement(RoomInterface, { hostSessionId: 'host-session', selectedProject: project }),
    ));

    await waitFor(() => expect(screen.getByText('설계안입니다')).toBeTruthy());
    expect(screen.getByText('로그인 화면 설계해줘')).toBeTruthy();
    expect(screen.getAllByText('설계자').length).toBeGreaterThan(0);
    expect(screen.getByText('대기 중')).toBeTruthy();

    emit({
      kind: 'room_state',
      roomId: 'room-1',
      state: { ...roomDetail.state, status: 'running', activeParticipantId: 'p-rev', activeSessionId: 'rev-session', activeParticipantIds: ['p-rev'], activeSessionIds: ['rev-session'], phase: 'turn', turnCount: 2 },
    });

    expect(screen.getByText('리뷰어 작업 중')).toBeTruthy();
    expect(sentFrames).toContainEqual({ type: 'chat.subscribe', sessions: [{ sessionId: 'rev-session', lastSeq: 0 }] });

    emit({ kind: 'text', role: 'user', id: 'local_1', sessionId: 'rev-session', content: 'INTERNAL PROMPT', seq: 1, timestamp: '2026-10-25T00:00:03.000Z' });
    emit({ kind: 'text', role: 'assistant', id: 'a1', sessionId: 'rev-session', content: '검토 중입니다', seq: 2, timestamp: '2026-10-25T00:00:04.000Z' });

    expect(screen.queryByText('INTERNAL PROMPT')).toBeNull();
    expect(screen.getByText('검토 중입니다')).toBeTruthy();

    // Frames for another room are ignored.
    emit({ kind: 'room_message', roomId: 'room-2', message: { ...roomDetail.messages[0], id: 50, text: '다른 방' } });
    expect(screen.queryByText('다른 방')).toBeNull();
  });

  it('uses the chat composer and sends to the room, with slash commands going to the host', async () => {
    roomCalls.length = 0;
    await renderRoom();

    const textarea = screen.getByPlaceholderText('메시지를 입력하세요 (@이름으로 지정)') as HTMLTextAreaElement;
    // The same footer a chat has: attach button and token usage.
    expect(screen.getByLabelText(i18n.t('chat:input.attachFiles'))).toBeTruthy();
    // The header carries the room-wide permission; a participant's own override
    // lives in its settings strip, which is closed here.
    expect(screen.getByLabelText('룸 권한')).toBeTruthy();
    expect(screen.queryByLabelText('권한')).toBeNull();

    fireEvent.change(textarea, { target: { value: '로그인도 봐줘' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(roomCalls.some((call) => call.name === 'postMessage')).toBe(true));
    expect(roomCalls.find((call) => call.name === 'postMessage')?.args).toEqual([
      'room-1',
      { content: '로그인도 봐줘', attachments: [], hostCommand: false },
    ]);

    roomCalls.length = 0;
    fireEvent.change(textarea, { target: { value: '/compact' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(roomCalls.some((call) => call.name === 'postMessage')).toBe(true));
    expect(roomCalls.find((call) => call.name === 'postMessage')?.args).toEqual([
      'room-1',
      { content: '/compact', attachments: [], hostCommand: true },
    ]);
  });

  it('opens one participant\'s settings beside the member list to change its permission or send it to standby', async () => {
    roomCalls.length = 0;
    await renderRoom();

    // 참가자는 버튼 하나로 접혀 있다. 펼친 목록에서 설정을 열어도 목록은 닫히지 않는다.
    fireEvent.click(screen.getByRole('button', { name: /^참가자 2/ }));
    fireEvent.click(screen.getByRole('button', { name: '리뷰어 설정' }));
    expect(screen.getByRole('button', { name: '설계자 설정' })).toBeTruthy();
    const region = screen.getByRole('region', { name: '리뷰어 설정' });
    expect(region).toBeTruthy();

    // 머리말에도 같은 이름의 단추가 있으므로 이 참가자의 것만 누른다.
    fireEvent.click(within(region).getByRole('button', { name: '전체 허용' }));
    await waitFor(() => expect(roomCalls.find((call) => call.name === 'updateParticipant')?.args)
      .toEqual(['room-1', 'p-rev', { permissionMode: 'full' }]));

    // 룸에서 아주 뺀다. 세션은 보관함으로 가고 사이드바에서도 사라진다.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '빼기' }));
    await waitFor(() => expect(roomCalls.find((call) => call.name === 'removeParticipant')?.args)
      .toEqual(['room-1', 'p-rev']));
    confirm.mockRestore();

    // The host is the room itself and has no remove button.
    fireEvent.click(screen.getByRole('button', { name: '설계자 설정' }));
    expect(screen.queryByRole('button', { name: '빼기' })).toBeNull();
  });

  it('shows a waiting message mid-turn with a button to interrupt the current speaker', async () => {
    roomCalls.length = 0;
    await renderRoom();

    emit({
      kind: 'room_state',
      roomId: 'room-1',
      state: { ...roomDetail.state, status: 'running', activeParticipantId: 'p-rev', activeSessionId: 'rev-session', activeParticipantIds: ['p-rev'], activeSessionIds: ['rev-session'], phase: 'turn', pendingUserMessage: true },
    });

    fireEvent.click(screen.getByRole('button', { name: '지금 끼어들기' }));
    await waitFor(() => expect(roomCalls.some((call) => call.name === 'interrupt')).toBe(true));
  });
  it('cancels the waiting message the server names, not just the latest one', async () => {
    roomCalls.length = 0;
    await renderRoom();
    const waiting = roomDetail.messages.find((message) => message.speaker === 'user')!;

    emit({
      kind: 'room_state',
      roomId: 'room-1',
      state: { ...roomDetail.state, status: 'running', activeParticipantId: 'p-rev', activeSessionId: 'rev-session', activeParticipantIds: ['p-rev'], activeSessionIds: ['rev-session'], phase: 'turn', pendingUserMessage: true, pendingMessageId: waiting.id },
    });

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(roomCalls.find((call) => call.name === 'cancelPendingMessage')?.args)
      .toEqual(['room-1', waiting.id]));
  });

  it('shows a reply as a card with its conclusion up front, the work folded away and the handoff at its foot', async () => {
    await renderRoom();

    // The handoff line itself is read into the footer rather than repeated in the text.
    expect(screen.queryByText('@리뷰어')).toBeNull();
    expect(screen.getByText('에게 넘김')).toBeTruthy();

    expect(screen.queryByText('화면 구조를 살펴보는 중이에요')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '작업 과정 보기' }));
    expect(screen.getByText('화면 구조를 살펴보는 중이에요')).toBeTruthy();
  });
  it('shows everyone working in parallel with their own live card, and toggles how the room collaborates', async () => {
    roomCalls.length = 0;
    sentFrames.length = 0;
    await renderRoom();

    emit({
      kind: 'room_state',
      roomId: 'room-1',
      state: {
        ...roomDetail.state,
        status: 'running',
        activeParticipantId: 'p-host',
        activeSessionId: 'host-session',
        activeParticipantIds: ['p-host', 'p-rev'],
        activeSessionIds: ['host-session', 'rev-session'],
        phase: 'working',
      },
    });

    expect(screen.getByText('2명 분담 작업 중')).toBeTruthy();
    // Both sessions are attached in one subscribe.
    expect(sentFrames).toContainEqual({
      type: 'chat.subscribe',
      sessions: [{ sessionId: 'host-session', lastSeq: 0 }, { sessionId: 'rev-session', lastSeq: 0 }],
    });
    emit({ kind: 'text', role: 'assistant', id: 'h1', sessionId: 'host-session', content: '인증 코드를 읽는 중', seq: 1, timestamp: '2026-10-25T00:00:05.000Z' });
    emit({ kind: 'text', role: 'assistant', id: 'r1', sessionId: 'rev-session', content: '테스트를 쓰는 중', seq: 1, timestamp: '2026-10-25T00:00:05.000Z' });
    expect(screen.getByText('인증 코드를 읽는 중')).toBeTruthy();
    expect(screen.getByText('테스트를 쓰는 중')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '의견' }));
    await waitFor(() => expect(roomCalls.find((call) => call.name === 'update')?.args).toEqual(['room-1', { discussion: false }]));
  });

  it('lets go of the bottom on a small upward scroll while a turn streams, and follows again only back at the bottom', async () => {
    await renderRoom();
    const timeline = document.querySelector('div.min-h-0.flex-1.overflow-y-auto') as HTMLDivElement;
    // jsdom 은 배치를 하지 않는다. 높이와 위치를 직접 들고 있는다.
    let height = 2000;
    let top = 1500;
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(timeline, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value; } });
    fireEvent.scroll(timeline);

    emit({
      kind: 'room_state',
      roomId: 'room-1',
      state: { ...roomDetail.state, status: 'running', activeParticipantId: 'p-rev', activeSessionId: 'rev-session', activeParticipantIds: ['p-rev'], activeSessionIds: ['rev-session'], phase: 'turn', turnCount: 2 },
    });

    // 트랙패드로 몇 px 만 올렸다. 바닥에서 10px 이라 거리만 보면 아직 "바닥 근처" 다.
    fireEvent.wheel(timeline, { deltaY: -10 });
    top = 1490;
    fireEvent.scroll(timeline);

    height = 2100;
    emit({ kind: 'text', role: 'assistant', id: 'a1', sessionId: 'rev-session', content: '검토 중입니다', seq: 1, timestamp: '2026-10-25T00:00:04.000Z' });
    expect(top).toBe(1490);

    // 바닥까지 직접 내려오면 다시 따라간다.
    top = height - 500;
    fireEvent.scroll(timeline);
    height = 2200;
    emit({ kind: 'text', role: 'assistant', id: 'a2', sessionId: 'rev-session', content: '계속 검토 중', seq: 2, timestamp: '2026-10-25T00:00:05.000Z' });
    expect(top).toBe(2200);
  });

  it('shows a participant\'s settings in place of the list on a phone, and returns to the list on close', async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 360;
    try {
      await renderRoom();
      fireEvent.click(screen.getByRole('button', { name: /^참가자 2/ }));
      const invite = screen.getByText('참가자 초대').closest('div.w-72') as HTMLElement;
      expect(invite.classList.contains('hidden')).toBe(false);

      fireEvent.click(within(invite).getAllByRole('button', { name: /설정$/ })[0]);
      const settings = screen.getByRole('region', { name: /설정$/ });
      expect(invite.classList.contains('hidden')).toBe(true);

      fireEvent.click(within(settings).getByRole('button', { name: '설정 닫기' }));
      expect(screen.queryByRole('region', { name: /설정$/ })).toBeNull();
      expect(invite.classList.contains('hidden')).toBe(false);
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it('opens the schedules from the toolbar above the input and closes them on an outside click', async () => {
    await renderRoom();
    const trigger = await screen.findByRole('button', { name: /^예약 1/ });
    expect(screen.queryByRole('dialog', { name: '예약 1개' })).toBeNull();

    fireEvent.click(trigger);
    const panel = screen.getByRole('dialog', { name: '예약 1개' });
    expect(within(panel).getByText('@리뷰어')).toBeTruthy();
    expect(within(panel).getByText('#3f2a9c')).toBeTruthy();

    // 창 안을 눌러도 닫히지 않는다.
    fireEvent.pointerDown(panel);
    expect(screen.getByRole('dialog', { name: '예약 1개' })).toBeTruthy();
    // 바깥을 누르면 닫힌다.
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '예약 1개' })).toBeNull());
  });

  it('quotes text selected in a participant reply into the room composer, without a new-session action', async () => {
    await renderRoom();
    // jsdom 은 배치를 하지 않으므로 고른 범위에 상자를 하나 준다.
    const selectionRect = { left: 0, right: 10, top: 0, bottom: 0, width: 10, height: 0 } as DOMRect;
    Range.prototype.getClientRects = () => [selectionRect] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => selectionRect;

    const reply = screen.getByText('설계안입니다');
    const firePointer = (type: 'pointerdown' | 'pointerup') => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'pointerType', { value: 'mouse' });
      fireEvent(reply, event);
    };
    firePointer('pointerdown');
    window.getSelection()?.selectAllChildren(reply);
    firePointer('pointerup');

    const toolbar = await screen.findByRole('toolbar', { name: '선택한 텍스트 작업' });
    expect(within(toolbar).getAllByRole('button').map((button) => button.textContent)).toEqual(['답장에 인용']);

    fireEvent.click(within(toolbar).getByText('답장에 인용'));
    const textarea = screen.getByPlaceholderText('메시지를 입력하세요 (@이름으로 지정)') as HTMLTextAreaElement;
    // 앞선 테스트가 남긴 초안이 있을 수 있으니 끝에 붙었는지만 본다.
    await waitFor(() => expect(textarea.value.endsWith('> 설계안입니다\n\n')).toBe(true));
    window.getSelection()?.removeAllRanges();
  });
});
