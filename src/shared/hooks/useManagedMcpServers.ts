import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { api, readApiJson } from '@/shared/api';
import type { ManagedMcpServer } from '@/shared/types';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

const POLL_MS = 5 * 60 * 1000;
/** 업데이트·재시작이 도는 동안에는 끝나는 것이 바로 보이도록 자주 본다. */
const BUSY_POLL_MS = 2000;
const SKIPPED_PREFERENCE_KEY = 'skippedMcpVersions';
/** 설정과 사이드바가 각자 상태를 읽으므로, 한쪽에서 누르면 다른 쪽도 바로 다시 읽게 한다. */
const ACTION_EVENT = 'managed-mcp:action';
const NO_SKIPPED: Record<string, string> = {};

/** 저장소가 같은 객체를 돌려주므로 그대로 구독해도 다시 그리기가 반복되지 않는다. */
const readSkipped = (): Record<string, string> => {
  const stored = readUserPreference<unknown>(SKIPPED_PREFERENCE_KEY, null);
  return typeof stored === 'object' && stored !== null ? stored as Record<string, string> : NO_SKIPPED;
};

/**
 * 관리 규격을 지원하는 MCP 서버의 버전·상태와 업데이트·재시작. mcp 모듈은 설정의 서버
 * 카드에, sidebar 는 새 버전 알림에 쓴다. 건너뛴 버전은 계정에 저장돼 기기마다 따라간다.
 */
export function useManagedMcpServers() {
  const [servers, setServers] = useState<ManagedMcpServer[]>([]);
  const skipped = useSyncExternalStore(subscribeToUserPreferences, readSkipped, readSkipped);

  const refresh = useCallback(async () => {
    try {
      const { data } = await readApiJson<{ data: { servers: ManagedMcpServer[] } }>(await api.providers.managedMcpServers());
      setServers(data.servers);
    } catch {
      // 이 앱의 서버가 재시작 중일 수 있다. 마지막으로 본 상태를 두고 다음에 다시 본다.
    }
  }, []);

  const isBusy = servers.some(({ state }) => state === 'updating' || state === 'restarting');

  useEffect(() => {
    void refresh();
    const interval = setInterval(() => void refresh(), isBusy ? BUSY_POLL_MS : POLL_MS);
    const handleAction = () => void refresh();
    window.addEventListener(ACTION_EVENT, handleAction);
    return () => {
      clearInterval(interval);
      window.removeEventListener(ACTION_EVENT, handleAction);
    };
  }, [refresh, isBusy]);

  const runAction = useCallback(async (id: string, action: 'update' | 'restart') => {
    await readApiJson(await api.providers.runManagedMcpAction(id, action));
    window.dispatchEvent(new Event(ACTION_EVENT));
    await refresh();
  }, [refresh]);

  const skipVersion = useCallback((server: ManagedMcpServer) => {
    if (server.latest) writeUserPreference(SKIPPED_PREFERENCE_KEY, { ...readSkipped(), [server.id]: server.latest });
  }, []);

  return { servers, skipped, runAction, skipVersion };
}
