import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { api, readApiJson } from '@/shared/api';
import { useEnabledProviders } from '@/shared/hooks/useEnabledProviders';
import { isVisibleProvider } from '@/shared/providerVisibility';
import type { PinnedConversationListItem, Project } from '@/shared/types';

/** 고정 목록 상태와 고정·해제 동작. 사이드바의 목록과 행 단추가 함께 본다. */
type SessionPinsState = {
  /** 최근에 고정한 것부터. 꺼 둔 CLI 의 대화는 뺐다. */
  sessions: PinnedConversationListItem[];
  pinnedIds: ReadonlySet<string>;
  /** 서버에서 한 번이라도 읽었는지. 그 전에는 고정 단추를 막는다. */
  ready: boolean;
  /** 마지막으로 읽거나 저장하다 실패했는지. 알던 목록은 그대로 둔다. */
  hasError: boolean;
  /** 저장 중인 대화. 저장이 겹쳐 순서가 꼬이지 않도록 한 번에 하나만 보낸다. */
  pendingSessionId: string | null;
  refresh: () => Promise<void>;
  setPinned: (sessionId: string, isPinned: boolean) => Promise<void>;
};

export const SessionPinsContext = createContext<SessionPinsState | null>(null);

/** 프로젝트 목록이 바뀐 뒤 고정 목록을 다시 읽기까지 기다리는 시간. 연달아 오는 갱신을 한 번으로 묶는다. */
const PROJECTS_REFRESH_DELAY_MS = 300;

async function fetchPinnedSessions(): Promise<PinnedConversationListItem[]> {
  const payload = await readApiJson<{ data?: { sessions?: PinnedConversationListItem[] } }>(await api.pinnedSessions());
  if (!Array.isArray(payload.data?.sessions)) {
    throw new Error('Invalid pinned sessions response');
  }
  return payload.data.sessions;
}

/**
 * Sidebar 가 감싸서 프로젝트 트리·대화 탭·검색 결과의 고정 단추가 같은 목록을 쓰게 한다.
 *
 * 처음 한 번 읽고, 프로젝트 목록이 바뀔 때(이름 바꾸기·보관·삭제·새 대화)와 고정을
 * 저장한 뒤에 다시 읽는다. 주기적으로 묻지는 않는다.
 */
export function SessionPinsProvider({ projects, children }: { projects: Project[]; children: ReactNode }) {
  // 서버가 확인해 준 고정 목록. 다시 읽는 동안에도 마지막 값을 보여 준다.
  const [allSessions, setAllSessions] = useState<PinnedConversationListItem[]>([]);
  // 처음 읽기를 마쳤는지. 그 전에 누르면 고정 여부를 모른 채 뒤집게 된다.
  const [ready, setReady] = useState(false);
  // 읽기·저장 실패를 알리고 다시 시도 단추를 보이게 한다.
  const [hasError, setHasError] = useState(false);
  // 저장 중인 행에 도는 표시를 보이고 다른 저장을 막는다.
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  // 늦게 도착한 옛 응답이 새 목록을 덮지 않도록 요청마다 번호를 붙인다.
  const sequenceRef = useRef(0);
  const mountedRef = useRef(true);
  const previousProjectsRef = useRef(projects);
  const enabledProviders = useEnabledProviders();

  const refresh = useCallback(async () => {
    const sequence = ++sequenceRef.current;
    try {
      const next = await fetchPinnedSessions();
      if (!mountedRef.current || sequence !== sequenceRef.current) return;
      // 내용이 같으면 같은 배열을 지켜 목록이 다시 그려지지 않게 한다.
      setAllSessions((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      setReady(true);
      setHasError(false);
    } catch (error) {
      if (!mountedRef.current || sequence !== sequenceRef.current) return;
      console.error('[Sidebar] Failed to load pinned sessions:', error);
      setHasError(true);
    }
  }, []);

  const setPinned = useCallback(async (sessionId: string, isPinned: boolean) => {
    if (pendingRef.current) return;
    pendingRef.current = sessionId;
    setPendingSessionId(sessionId);
    try {
      await readApiJson(await api.setSessionPinned(sessionId, isPinned));
      // 응답에는 목록이 없다(잠긴 대화가 새지 않게). 저장한 뒤 목록을 다시 읽는다.
      await refresh();
    } catch (error) {
      if (mountedRef.current) {
        console.error('[Sidebar] Failed to save session pin:', error);
        setHasError(true);
      }
    } finally {
      pendingRef.current = null;
      if (mountedRef.current) setPendingSessionId(null);
    }
  }, [refresh]);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    return () => {
      mountedRef.current = false;
      sequenceRef.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    if (previousProjectsRef.current === projects) return;
    previousProjectsRef.current = projects;
    const timer = window.setTimeout(() => void refresh(), PROJECTS_REFRESH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [projects, refresh]);

  const sessions = useMemo(
    () => allSessions.filter((session) => isVisibleProvider(session.provider, enabledProviders)),
    [allSessions, enabledProviders],
  );
  const pinnedIds = useMemo(() => new Set(sessions.map((session) => session.sessionId)), [sessions]);
  const value = useMemo<SessionPinsState>(() => ({
    sessions, pinnedIds, ready, hasError, pendingSessionId, refresh, setPinned,
  }), [sessions, pinnedIds, ready, hasError, pendingSessionId, refresh, setPinned]);

  return <SessionPinsContext.Provider value={value}>{children}</SessionPinsContext.Provider>;
}
