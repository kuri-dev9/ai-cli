import assert from 'node:assert/strict';

import { act, render, renderHook, screen } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, test, vi } from 'vitest';

import QueuedMessageCard from '@/modules/chat/composer/QueuedMessageCard';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';
import { i18n } from '@/modules/i18n';
import type { PermissionMode, Project, ProjectSession, ServerEvent } from '@/shared/types';

/**
 * 대기 글 "지금 끼워 넣기": 턴이 도는 동안 대기 글을 그 턴에 넣고(`chat.steer`),
 * 에이전트가 읽으면(메아리) 카드를 걷고, 받을 턴이 없거나 읽지 않은 채 턴이 끝나면
 * 대기열 맨 앞으로 되돌린다.
 */

const serverQueue = vi.hoisted(() => ({
  items: [] as Array<{ content: string; attachments?: unknown[] }>,
}));

vi.mock('@/shared/chatDrafts', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    hydrateChatDrafts: async () => undefined,
    readQueuedMessages: () => serverQueue.items,
    // 컴포저가 쓴 대기열을 서버가 가진 것처럼 남긴다.
    writeQueuedMessages: (_scope: string, messages: Array<{ content: string }>) => {
      serverQueue.items = messages;
    },
  };
});

const PROJECT: Project = {
  projectId: 'project-1',
  displayName: 'Project One',
  fullPath: '/tmp/project-one',
};
const SESSION: ProjectSession = { id: 'session-steer' };

type Sent = { type: string; sessionId?: string; messageId?: string; content?: string; options?: { attachments?: unknown[] } };

const renderComposer = ({ supportsSteering = true } = {}) => {
  const sent: Sent[] = [];
  const view = renderHook(
    ({ isLoading }: { isLoading: boolean }) =>
      useChatComposerState({
        selectedProject: PROJECT,
        selectedSession: SESSION,
        currentSessionId: SESSION.id,
        provider: 'claude',
        permissionMode: 'default',
        cyclePermissionMode: () => undefined,
        resolvePermissionModeForProvider: () => 'default' as PermissionMode,
        currentProviderModel: 'test-model',
        currentProviderEffort: 'medium',
        isLoading,
        supportsSteering,
        canAbortSession: isLoading,
        tokenBudget: null,
        sendMessage: (message) => {
          sent.push(message as Sent);
          return true;
        },
        scrollToBottom: () => undefined,
        addMessage: () => undefined,
        setIsUserScrolledUp: () => undefined,
        setPendingPermissionRequests: () => undefined,
      }),
    { initialProps: { isLoading: true } },
  );
  return { view, sent };
};

const initialLanguage = i18n.language;

beforeAll(async () => {
  await i18n.changeLanguage('ko');
  await i18n.loadNamespaces('chat');
});

afterAll(async () => {
  await i18n.changeLanguage(initialLanguage);
});

beforeEach(() => {
  serverQueue.items = [
    { content: '먼저 보낼 글', attachments: [{ path: 'a.png', name: 'a.png' }] },
    { content: '두 번째 글' },
  ];
});

test('끼워 넣기 버튼은 onSteer 를 줄 때만 보인다', () => {
  const { rerender } = render(
    <QueuedMessageCard content="글" onEdit={() => undefined} onDelete={() => undefined} />,
  );
  assert.equal(screen.queryByText('지금 끼워 넣기'), null);

  const onSteer = vi.fn();
  rerender(<QueuedMessageCard content="글" onEdit={() => undefined} onDelete={() => undefined} onSteer={onSteer} />);
  act(() => {
    screen.getByText('지금 끼워 넣기').click();
  });
  assert.equal(onSteer.mock.calls.length, 1);
});

test('턴이 돌고 있고 프로바이더가 지원할 때만 끼워 넣을 수 있다', () => {
  const supported = renderComposer();
  assert.equal(supported.view.result.current.canSteerQueuedDrafts, true);
  supported.view.rerender({ isLoading: false });
  assert.equal(supported.view.result.current.canSteerQueuedDrafts, false);

  const unsupported = renderComposer({ supportsSteering: false });
  assert.equal(unsupported.view.result.current.canSteerQueuedDrafts, false);
});

test('끼워 넣으면 대기열에서 빠지고, 메아리가 오면 카드가 걷힌다', () => {
  const { view, sent } = renderComposer();
  act(() => view.result.current.steerQueuedDraft(0));

  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'chat.steer');
  assert.equal(sent[0].sessionId, SESSION.id);
  assert.equal(sent[0].content, '먼저 보낼 글');
  assert.deepEqual(sent[0].options?.attachments, [{ path: 'a.png', name: 'a.png' }]);
  assert.match(String(sent[0].messageId), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['두 번째 글']);
  assert.equal(view.result.current.pendingSteers.length, 1);
  assert.equal(view.result.current.pendingSteers[0].status, 'sending');

  const messageId = String(sent[0].messageId);
  act(() => view.result.current.handleSteerOutcome(SESSION.id as string, messageId, 'accepted'));
  assert.equal(view.result.current.pendingSteers[0].status, 'accepted');

  // 다른 사용자 글은 상관없다.
  act(() => view.result.current.handleSteerOutcome(SESSION.id as string, 'other-id', 'delivered'));
  assert.equal(view.result.current.pendingSteers.length, 1);

  // 이미지가 있으면 메아리 id 가 `<id>_text_0` 으로 갈라진다.
  act(() => view.result.current.handleSteerOutcome(SESSION.id as string, `${messageId}_text_0`, 'delivered'));
  assert.equal(view.result.current.pendingSteers.length, 0);

  // 전달된 글은 턴이 끝나도 대기열로 돌아오지 않는다.
  view.rerender({ isLoading: false });
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['두 번째 글']);
});

test('STEER_UNAVAILABLE 이면 대기열 맨 앞으로 되돌린다', () => {
  const { view, sent } = renderComposer();
  act(() => view.result.current.steerQueuedDraft(0));
  const messageId = String(sent[0].messageId);

  act(() => view.result.current.handleSteerOutcome(SESSION.id as string, messageId, 'refused'));

  assert.equal(view.result.current.pendingSteers.length, 0);
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['먼저 보낼 글', '두 번째 글']);
  assert.deepEqual(view.result.current.queuedDrafts[0].uploadedAttachments, [{ path: 'a.png', name: 'a.png' }]);
});

test('받았지만 읽히지 않은 채 턴이 끝나면 대기열 맨 앞으로 되돌린다', () => {
  const { view, sent } = renderComposer();
  act(() => view.result.current.steerQueuedDraft(0));
  const messageId = String(sent[0].messageId);
  act(() => view.result.current.handleSteerOutcome(SESSION.id as string, messageId, 'accepted'));

  view.rerender({ isLoading: false });

  assert.equal(view.result.current.pendingSteers.length, 0);
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['먼저 보낼 글', '두 번째 글']);
});

test('사용자가 중지해서 턴이 끝나면 읽히지 않은 글을 대기열이 아니라 입력창으로 돌린다', () => {
  const { view, sent } = renderComposer();
  act(() => view.result.current.steerQueuedDraft(0));
  const messageId = String(sent[0].messageId);
  act(() => view.result.current.handleSteerOutcome(SESSION.id as string, messageId, 'accepted'));

  act(() => view.result.current.handleAbortSession());
  view.rerender({ isLoading: false });

  assert.equal(view.result.current.pendingSteers.length, 0);
  assert.equal(view.result.current.input, '먼저 보낼 글');
  assert.deepEqual(view.result.current.queuedDrafts.map((draft) => draft.content), ['두 번째 글']);
});

test('슬래시 명령은 끼워 넣지 않는다', () => {
  serverQueue.items = [{ content: '/compact' }];
  const { view, sent } = renderComposer();
  act(() => view.result.current.steerQueuedDraft(0));

  assert.equal(sent.length, 0);
  assert.equal(view.result.current.queuedDrafts.length, 1);
});

test('실시간 처리기는 STEER_UNAVAILABLE 을 오류로 그리지 않고 컴포저에 넘긴다', () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const appendRealtime = vi.fn();
  const onSessionIdle = vi.fn();
  const onSteerOutcome = vi.fn();
  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (next) => {
      listener = next;
      return () => undefined;
    },
    provider: 'claude',
    selectedSession: SESSION,
    currentSessionId: SESSION.id,
    setTokenBudget: () => undefined,
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => undefined,
    streamTimerRef: { current: null },
    accumulatedStreamRef: { current: new Map() },
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    onSessionIdle,
    requestLatestMessages: async () => undefined,
    sessionStore: { appendRealtime } as unknown as SessionStore,
    onSteerOutcome,
  }));

  const emit = (event: Record<string, unknown>) => (listener as unknown as (event: ServerEvent) => void)(event as ServerEvent);
  emit({ kind: 'chat_steer_accepted', sessionId: SESSION.id, messageId: 'm-1' });
  emit({ kind: 'protocol_error', code: 'STEER_UNAVAILABLE', sessionId: SESSION.id, messageId: 'm-2', error: 'no turn' });
  emit({ kind: 'text', role: 'user', id: 'm-3', sessionId: SESSION.id, content: 'hi' });

  assert.deepEqual(onSteerOutcome.mock.calls, [
    [SESSION.id, 'm-1', 'accepted'],
    [SESSION.id, 'm-2', 'refused'],
    [SESSION.id, 'm-3', 'delivered'],
  ]);
  assert.equal(onSessionIdle.mock.calls.length, 0, '실행이 실패한 것이 아니다');
  // 메아리만 대화에 들어간다.
  assert.equal(appendRealtime.mock.calls.length, 1);
});
