import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  askNotificationPermissionOnNextClick,
  holdTitleMark,
  isPageAttended,
  showApprovalNotification,
} from '@/modules/project-workspace/utils/approvalAlerts';
import { MCP_ELICITATION_TOOL_NAME } from '@/shared/constants';
import { usePendingApprovals, useSessionProtectionActions } from '@/shared/context/SessionProtectionContext';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import { useRoomIndex } from '@/shared/hooks/useRoomIndex';
import { closedSessionLockKey } from '@/shared/projectLocks';
import type { Project } from '@/shared/types';
import { getSessionTitle, playNotificationSound } from '@/shared/utils';

type UseApprovalAlertsArgs = {
  projects: Project[];
  /** The conversation whose answer panel is on screen, or null when another tab covers it. */
  visibleSessionId: string | null;
};

/**
 * 질문이나 승인 요청이 왔는데 사용자가 그 대화를 보고 있지 않으면 알린다.
 *
 * Used by ProjectEffects. 소리와 브라우저 알림은 요청마다 한 번, 탭 제목 표시는 답할 때까지 둔다.
 */
export function useApprovalAlerts({ projects, visibleSessionId }: UseApprovalAlertsArgs): void {
  const { t } = useTranslation('sidebar');
  const { subscribe } = useWebSocket();
  const { refreshRunningSessions } = useSessionProtectionActions();
  const pendingApprovals = usePendingApprovals();
  const rooms = useRoomIndex();
  // Whether the user is looking at this tab; leaving it with a question open brings the title mark up.
  const [pageAttended, setPageAttended] = useState(isPageAttended);
  const seenRequestIdsRef = useRef(new Set<string>());
  // The project list changes on every run; only the newest one is needed, at the moment of alerting.
  const projectsRef = useRef(projects);
  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  useEffect(() => subscribe((event) => {
    if (event.kind === 'approvals_changed' || event.kind === 'websocket_reconnected') {
      void refreshRunningSessions();
    }
  }), [refreshRunningSessions, subscribe]);

  useEffect(() => {
    const update = () => setPageAttended(isPageAttended());
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  }, []);

  // 룸 화면은 참가자들의 요청까지 함께 보여 준다.
  const visibleSessionIds = useMemo(() => {
    const ids = new Set<string>(visibleSessionId ? [visibleSessionId] : []);
    const room = rooms?.find(({ hostSessionId }) => hostSessionId === visibleSessionId);
    room?.participants.forEach(({ sessionId }) => { if (sessionId) ids.add(sessionId); });
    return ids;
  }, [rooms, visibleSessionId]);

  const hasUnattended = [...pendingApprovals.keys()].some(
    (sessionId) => !pageAttended || !visibleSessionIds.has(sessionId),
  );

  useEffect(() => {
    for (const [sessionId, requests] of pendingApprovals) {
      const fresh = requests.filter(({ requestId }) => !seenRequestIdsRef.current.has(requestId));
      if (fresh.length === 0) continue;
      fresh.forEach(({ requestId }) => seenRequestIdsRef.current.add(requestId));

      const isOnScreen = visibleSessionIds.has(sessionId);
      if (isOnScreen && pageAttended) continue;
      // 화면에 열린 대화의 소리는 대화창이 낸다.
      if (!isOnScreen) void playNotificationSound();

      const session = projectsRef.current
        .flatMap((project) => project.sessions ?? [])
        .find(({ id }) => id === sessionId);
      // MCP 서버의 입력 요청도 승인보다는 답을 바라는 질문이다.
      const isQuestion = fresh.some(({ toolName }) => toolName === 'AskUserQuestion' || toolName === MCP_ELICITATION_TOOL_NAME);
      void showApprovalNotification({
        sessionId,
        provider: session?.__provider,
        title: t(isQuestion ? 'approvalAlert.question' : 'approvalAlert.permission'),
        // 잠근 대화의 이름은 알림에 내보이지 않는다.
        body: session && !closedSessionLockKey(session) ? getSessionTitle(session) : t('approvalAlert.body'),
      });
    }
  }, [pageAttended, pendingApprovals, t, visibleSessionIds]);

  const hasPending = pendingApprovals.size > 0;
  useEffect(() => (hasPending ? askNotificationPermissionOnNextClick() : undefined), [hasPending]);

  const titleLabel = t('sessions.awaitingAnswer');
  useEffect(() => (hasUnattended ? holdTitleMark(titleLabel) : undefined), [hasUnattended, titleLabel]);
}
