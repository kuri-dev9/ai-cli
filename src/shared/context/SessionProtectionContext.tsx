import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { ReactNode } from 'react';

import {
  useSessionProtection,
} from '@/shared/hooks/useSessionProtection';
import type { IsSessionProcessing, MarkSessionIdle, MarkSessionProcessing, PendingApprovalsBySession, PendingApprovalSummary, SessionActivityMap, SyncProcessingSessions } from '@/shared/types';
import { api } from '@/shared/api';

type RunningSessionApiItem = {
  sessionId?: unknown;
  startedAt?: unknown;
  statusText?: unknown;
  canInterrupt?: unknown;
  pendingApprovals?: unknown;
};

type RunningSessionsApiPayload = {
  data?: {
    sessions?: RunningSessionApiItem[];
  };
};

type SessionProtectionActions = {
  markSessionProcessing: MarkSessionProcessing;
  markSessionIdle: MarkSessionIdle;
  syncProcessingSessions: SyncProcessingSessions;
  isSessionProcessing: IsSessionProcessing;
  /** Re-reads the running-session list now instead of at the next poll. */
  refreshRunningSessions: () => Promise<void>;
};

const SessionProtectionStateContext = createContext<SessionActivityMap | null>(null);
const SessionProtectionActionsContext = createContext<SessionProtectionActions | null>(null);
const BusySessionIdsContext = createContext<ReadonlySet<string> | null>(null);

const NO_PENDING_APPROVALS: PendingApprovalsBySession = new Map();
// 값이 없는 것이 보통이라 기본값을 둔다. 사이드바 줄처럼 따로 그려지는 부품이 이 Provider 없이도 선다.
const PendingApprovalsContext = createContext<PendingApprovalsBySession>(NO_PENDING_APPROVALS);

const readPendingApprovals = (sessions: RunningSessionApiItem[]): PendingApprovalsBySession => {
  const bySession = new Map<string, PendingApprovalSummary[]>();
  for (const { sessionId, pendingApprovals } of sessions) {
    if (typeof sessionId !== 'string' || !Array.isArray(pendingApprovals) || pendingApprovals.length === 0) {
      continue;
    }
    bySession.set(sessionId, pendingApprovals as PendingApprovalSummary[]);
  }
  return bySession;
};

const approvalsKey = (approvals: PendingApprovalsBySession): string => (
  [...approvals].map(([sessionId, requests]) => (
    `${sessionId}:${requests.map((request) => request.requestId).join(',')}`
  )).join('|')
);

/**
 * The set of session ids currently producing a response, with a stable identity
 * while membership is unchanged.
 *
 * Every provider `status` frame rewrites an entry's `statusText`, which
 * allocates a new activity map several times a second during a run. Consumers
 * that only need membership — the sidebar renders a dot per row and a running
 * count — would re-render on all of it.
 */
function useBusySessionIds(processingSessions: SessionActivityMap): ReadonlySet<string> {
  // Deriving the set from a membership key, rather than from the map, keeps its
  // identity stable across the `statusText` rewrites without reading a ref
  // during render. Session ids never contain a NUL, so it is a safe separator.
  const membershipKey = [...processingSessions.keys()].sort().join('\u0000');

  return useMemo(
    () => new Set(membershipKey ? membershipKey.split('\u0000') : []),
    [membershipKey],
  );
}

const parseStartedAt = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** Mounted by the project-workspace route; tracks which sessions are producing a response so chat, sidebar and project-workspace agree on session activity. */
export function SessionProtectionProvider({ children }: { children: ReactNode }) {
  const {
    processingSessions,
    markSessionProcessing,
    markSessionIdle,
    syncProcessingSessions,
    isSessionProcessing,
  } = useSessionProtection();
  // 답을 기다리는 요청. 서버만 정확히 아는 값이라 실행 목록을 읽을 때마다 받아 둔다.
  // 사이드바 표시, 브라우저 알림, 사라진 질문 창을 되살리는 일이 모두 이것을 본다.
  const [pendingApprovals, setPendingApprovals] = useState<PendingApprovalsBySession>(NO_PENDING_APPROVALS);

  const refreshRunningSessions = useCallback(async () => {
    try {
      const response = await api.runningSessions();
      if (!response.ok) {
        return;
      }

      const payload = (await response.json()) as RunningSessionsApiPayload;
      const sessions = Array.isArray(payload.data?.sessions) ? payload.data.sessions : [];

      // 달라진 것이 없으면 같은 객체를 지켜 몇 초마다 사이드바가 다시 그려지지 않게 한다.
      const nextApprovals = readPendingApprovals(sessions);
      setPendingApprovals((previous) => (
        approvalsKey(previous) === approvalsKey(nextApprovals) ? previous : nextApprovals
      ));

      syncProcessingSessions(
        sessions
          .map((session) => {
            if (typeof session.sessionId !== 'string' || !session.sessionId) {
              return null;
            }

            return {
              sessionId: session.sessionId,
              startedAt: parseStartedAt(session.startedAt),
              statusText: typeof session.statusText === 'string' ? session.statusText : undefined,
              canInterrupt: typeof session.canInterrupt === 'boolean' ? session.canInterrupt : undefined,
            };
          })
          .filter((session): session is NonNullable<typeof session> => Boolean(session)),
      );
    } catch (error) {
      console.error('[SessionProtection] Failed to sync running sessions:', error);
    }
  }, [syncProcessingSessions]);

  useEffect(() => {
    void refreshRunningSessions();
  }, [refreshRunningSessions]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      void refreshRunningSessions();
    }, 5000);

    return () => window.clearInterval(interval);
  }, [refreshRunningSessions]);

  const actions = useMemo<SessionProtectionActions>(
    () => ({
      markSessionProcessing,
      markSessionIdle,
      syncProcessingSessions,
      isSessionProcessing,
      refreshRunningSessions,
    }),
    [
      isSessionProcessing,
      markSessionIdle,
      markSessionProcessing,
      refreshRunningSessions,
      syncProcessingSessions,
    ],
  );

  const busySessionIds = useBusySessionIds(processingSessions);

  return (
    <SessionProtectionActionsContext.Provider value={actions}>
      <BusySessionIdsContext.Provider value={busySessionIds}>
        <SessionProtectionStateContext.Provider value={processingSessions}>
          <PendingApprovalsContext.Provider value={pendingApprovals}>
            {children}
          </PendingApprovalsContext.Provider>
        </SessionProtectionStateContext.Provider>
      </BusySessionIdsContext.Provider>
    </SessionProtectionActionsContext.Provider>
  );
}

/**
 * Membership-only view of the running sessions. Prefer this over
 * useProcessingSessions wherever the activity details are not rendered.
 */
export function useBusySessionIdSet(): ReadonlySet<string> {
  const busySessionIds = useContext(BusySessionIdsContext);
  if (!busySessionIds) {
    throw new Error('useBusySessionIdSet must be used within SessionProtectionProvider');
  }
  return busySessionIds;
}

/** Requests waiting for the user in every running session. Used by the sidebar marks, the browser alerts and chat's prompt recovery. */
export function usePendingApprovals(): PendingApprovalsBySession {
  return useContext(PendingApprovalsContext);
}

export function useProcessingSessions(): SessionActivityMap {
  const processingSessions = useContext(SessionProtectionStateContext);
  if (!processingSessions) {
    throw new Error('useProcessingSessions must be used within SessionProtectionProvider');
  }
  return processingSessions;
}

export function useSessionProtectionActions(): SessionProtectionActions {
  const actions = useContext(SessionProtectionActionsContext);
  if (!actions) {
    throw new Error('useSessionProtectionActions must be used within SessionProtectionProvider');
  }
  return actions;
}
