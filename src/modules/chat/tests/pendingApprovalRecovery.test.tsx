import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { PendingApprovalsBySession, PendingPermissionRequest } from '@/shared/types';

let pendingApprovals: PendingApprovalsBySession = new Map();
vi.mock('@/shared/context/SessionProtectionContext', () => ({ usePendingApprovals: () => pendingApprovals }));

const { usePendingApprovalRecovery } = await import('@/modules/chat/hooks/usePendingApprovalRecovery');

const shown: PendingPermissionRequest[] = [{ requestId: 'r1', toolName: 'AskUserQuestion' }];

beforeEach(() => {
  vi.useFakeTimers();
  pendingApprovals = new Map([['s1', [{ requestId: 'r1', toolName: 'AskUserQuestion' }]]]);
});
afterEach(() => { vi.useRealTimers(); });

test('서버가 기다리는 질문이 화면에 없으면 나타날 때까지 다시 구독한다', () => {
  const resubscribe = vi.fn();
  const { rerender } = renderHook(
    ({ requests }) => usePendingApprovalRecovery('s1', requests, resubscribe),
    { initialProps: { requests: [] as PendingPermissionRequest[] } },
  );

  vi.advanceTimersByTime(1400);
  assert.equal(resubscribe.mock.calls.length, 0);
  vi.advanceTimersByTime(200);
  assert.deepEqual(resubscribe.mock.calls, [['s1']]);
  vi.advanceTimersByTime(5000);
  assert.equal(resubscribe.mock.calls.length, 2);

  rerender({ requests: shown });
  vi.advanceTimersByTime(20000);
  assert.equal(resubscribe.mock.calls.length, 2);
});

test('창이 이미 보이거나 다른 대화의 질문이면 아무것도 하지 않는다', () => {
  const resubscribe = vi.fn();
  renderHook(() => usePendingApprovalRecovery('s1', shown, resubscribe));
  renderHook(() => usePendingApprovalRecovery('s2', [], resubscribe));
  vi.advanceTimersByTime(20000);
  assert.equal(resubscribe.mock.calls.length, 0);
});
