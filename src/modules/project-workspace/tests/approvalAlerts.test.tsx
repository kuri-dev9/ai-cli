import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import type { PendingApprovalsBySession, Project, RoomIndexEntry, ServerEvent } from '@/shared/types';

const refreshRunningSessions = vi.fn(async () => {});
const playNotificationSound = vi.fn(async () => {});
const showNotification = vi.fn(async (_title: string, _options?: NotificationOptions) => {});
let pendingApprovals: PendingApprovalsBySession = new Map();
let rooms: RoomIndexEntry[] = [];
let listener: ((event: ServerEvent) => void) | null = null;
let actionRequired = true;
const subscribe = (next: (event: ServerEvent) => void) => {
  listener = next;
  return () => { listener = null; };
};

vi.mock('@/shared/context/SessionProtectionContext', () => ({
  usePendingApprovals: () => pendingApprovals,
  useSessionProtectionActions: () => ({ refreshRunningSessions }),
}));
vi.mock('@/shared/context/WebSocketContext', () => ({ useWebSocket: () => ({ subscribe }) }));
vi.mock('@/shared/hooks/useRoomIndex', () => ({ useRoomIndex: () => rooms }));
vi.mock('@/shared/utils', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  playNotificationSound,
}));
vi.mock('@/shared/api', () => ({
  api: { settings: { notificationPreferences: async () => ({}) } },
  readApiJson: async () => ({ preferences: { channels: { webPush: false }, events: { actionRequired } } }),
}));

const { useApprovalAlerts } = await import('@/modules/project-workspace/hooks/useApprovalAlerts');

const projects = [{ projectId: 'p', sessions: [{ id: 's1', summary: '배포 준비', __provider: 'claude' }] }] as unknown as Project[];
const ask = (sessionId: string, requestId = 'r1'): PendingApprovalsBySession => (
  new Map([[sessionId, [{ requestId, toolName: 'AskUserQuestion' }]]])
);
const mount = (visibleSessionId: string | null) => renderHook(
  (props: { visibleSessionId: string | null }) => useApprovalAlerts({ projects, ...props }),
  { initialProps: { visibleSessionId } },
);

beforeEach(() => {
  pendingApprovals = new Map();
  rooms = [];
  actionRequired = true;
  document.title = '내 프로젝트';
  vi.clearAllMocks();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('Notification', { permission: 'granted' });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ showNotification }) },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

test('다른 대화에 질문이 오면 소리·알림·탭 제목으로 한 번만 알린다', async () => {
  pendingApprovals = ask('s1');
  const { rerender } = mount('other');

  await waitFor(() => assert.equal(showNotification.mock.calls.length, 1));
  const [title, options] = showNotification.mock.calls[0];
  assert.equal(title, '질문에 답해 주세요');
  assert.equal(options?.body, '배포 준비');
  assert.equal(options?.tag, 'claude:s1:permission.required');
  assert.equal(playNotificationSound.mock.calls.length, 1);
  assert.equal(document.title, '🔔 답변 대기 · 내 프로젝트');

  pendingApprovals = ask('s1');
  rerender({ visibleSessionId: 'other' });
  assert.equal(playNotificationSound.mock.calls.length, 1);

  pendingApprovals = new Map();
  rerender({ visibleSessionId: 'other' });
  assert.equal(document.title, '내 프로젝트');
});

test('보고 있는 대화의 질문은 알리지 않고, 탭을 떠나면 제목에만 표시한다', async () => {
  pendingApprovals = ask('s1');
  mount('s1');
  assert.equal(document.title, '내 프로젝트');

  vi.mocked(document.hasFocus).mockReturnValue(false);
  act(() => { window.dispatchEvent(new Event('blur')); });
  assert.equal(document.title, '🔔 답변 대기 · 내 프로젝트');
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(showNotification.mock.calls.length, 0);
  assert.equal(playNotificationSound.mock.calls.length, 0);
});

test('룸을 보고 있으면 참가자의 질문도 보고 있는 것으로 친다', () => {
  rooms = [{ hostSessionId: 'host', participants: [{ sessionId: 's1' }] }] as unknown as RoomIndexEntry[];
  pendingApprovals = ask('s1');
  mount('host');
  assert.equal(document.title, '내 프로젝트');
  assert.equal(playNotificationSound.mock.calls.length, 0);
});

test('설정에서 확인 필요 알림을 끄면 브라우저 알림은 띄우지 않는다', async () => {
  actionRequired = false;
  pendingApprovals = ask('s1');
  mount(null);
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(showNotification.mock.calls.length, 0);
  assert.equal(document.title, '🔔 답변 대기 · 내 프로젝트');
});

test('대기 목록이 바뀌었다는 신호를 받으면 바로 다시 읽는다', () => {
  mount(null);
  listener?.({ kind: 'approvals_changed' } as ServerEvent);
  listener?.({ kind: 'status' } as ServerEvent);
  assert.equal(refreshRunningSessions.mock.calls.length, 1);
});

test('MCP 서버의 입력 요청은 승인이 아니라 질문으로 알린다', async () => {
  pendingApprovals = new Map([['s1', [{ requestId: 'r-mcp', toolName: 'McpElicitation' }]]]) as PendingApprovalsBySession;
  mount('other');

  await waitFor(() => assert.equal(showNotification.mock.calls.length, 1));
  assert.equal(showNotification.mock.calls[0][0], '질문에 답해 주세요');
});
