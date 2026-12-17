import { useEffect } from 'react';

import { usePendingApprovals } from '@/shared/context/SessionProtectionContext';
import type { PendingPermissionRequest } from '@/shared/types';

/** 방금 온 요청이 소켓으로 먼저 도착할 시간. 그 뒤에도 없으면 놓친 것으로 본다. */
const FIRST_CHECK_MS = 1500;
const RETRY_MS = 5000;

/**
 * 서버는 답을 기다리는데 이 화면에는 답변 창이 없을 때 다시 받아 온다.
 *
 * Used by ChatInterface. 소켓이 바뀌는 틈에 요청 프레임을 놓치면 대화는 "작업중"인 채
 * 답할 곳이 없다. 다시 구독하면 응답에 기다리는 요청이 모두 실려 온다.
 */
export function usePendingApprovalRecovery(
  sessionId: string | null,
  shownRequests: PendingPermissionRequest[],
  resubscribe: (sessionId: string) => void,
): void {
  const waiting = usePendingApprovals().get(sessionId ?? '') ?? [];
  const isMissing = waiting.some(
    ({ requestId }) => !shownRequests.some((request) => request.requestId === requestId),
  );

  useEffect(() => {
    if (!sessionId || !isMissing) {
      return undefined;
    }
    let timer = window.setTimeout(function check() {
      resubscribe(sessionId);
      timer = window.setTimeout(check, RETRY_MS);
    }, FIRST_CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [isMissing, resubscribe, sessionId]);
}
