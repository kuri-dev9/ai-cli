import { useCallback, useEffect, useMemo, useState } from 'react';

import { APP_VERSION } from '@/shared/constants';
import { buildReleaseNotes, useAppUpdateStatus } from '@/shared/hooks/useAppUpdateStatus';
import type { AgentSdkUpdate, InstallMode, ReleaseInfo, ServerRestartState } from '@/shared/types';

const HEALTH_POLL_MS = 5 * 60 * 1000;
/** SDK 를 설치하거나 재시작하는 동안에는 단계가 바뀌는 것이 보이도록 자주 본다. */
const BUSY_POLL_MS = 3000;

export const useVersionCheck = (owner: string, repo: string) => {
  // 이 포크는 GitHub 릴리스를 만들지 않는다. 서버가 저장소(origin/main)의 버전과 커밋을
  // 읽어 주고, 사용자가 건너뛴 버전이면 알리지 않는다. 설정의 업데이트 탭과 같은 값이다.
  const { status: appUpdate, shouldRecommend } = useAppUpdateStatus();
  const updateAvailable = shouldRecommend;
  const latestVersion = appUpdate?.latestVersion ?? null;
  const releaseInfo = useMemo<ReleaseInfo | null>(() => (
    appUpdate?.updateAvailable && latestVersion
      ? {
        title: `v${latestVersion}`,
        body: buildReleaseNotes(appUpdate.changes),
        htmlUrl: `https://github.com/${owner}/${repo}/commits/main`,
        publishedAt: appUpdate.checkedAt ?? '',
      }
      : null
  ), [appUpdate, latestVersion, owner, repo]);
  const [installMode, setInstallMode] = useState<InstallMode>('git');
  const [runningVersion, setRunningVersion] = useState<string | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);
  const [agentSdkUpdates, setAgentSdkUpdates] = useState<AgentSdkUpdate[]>([]);
  const [serverRestart, setServerRestart] = useState<ServerRestartState>({ available: false, status: 'idle' });

  const refreshHealth = useCallback(async () => {
    try {
      const response = await fetch('/health');
      const data = await response.json();
      if (data.installMode === 'npm' || data.installMode === 'git') {
        setInstallMode(data.installMode);
      }
      // `data.version` is the version the server process is actually running.
      // This module's `version` is baked into the frontend bundle at build
      // time, so it reflects the installed (on-disk) package. If they differ,
      // the package was updated but the server process was not restarted, and
      // DB-backed actions may silently fail until it is.
      if (typeof data.version === 'string' && data.version.length > 0) {
        setRunningVersion(data.version);
        setRestartRequired(data.version !== APP_VERSION);
      }
      setAgentSdkUpdates(Array.isArray(data.agentSdkUpdates) ? data.agentSdkUpdates : []);
      setServerRestart(data.serverRestart ?? { available: false, status: 'idle' });
    } catch {
      // Default to git / no restart hint on error
    }
  }, []);

  const isBusy = serverRestart.status === 'running' || agentSdkUpdates.some((update) => update.status === 'running');

  useEffect(() => {
    void refreshHealth();
    // 새 버전 확인은 서버가 하루에 한 번 하므로, 탭을 오래 켜 두어도 알 수 있게 가끔 다시 본다.
    const interval = setInterval(() => void refreshHealth(), isBusy ? BUSY_POLL_MS : HEALTH_POLL_MS);
    return () => clearInterval(interval);
  }, [refreshHealth, isBusy]);

  return { updateAvailable, latestVersion, currentVersion: APP_VERSION, releaseInfo, installMode, runningVersion, restartRequired, agentSdkUpdates, serverRestart, refreshHealth };
};
