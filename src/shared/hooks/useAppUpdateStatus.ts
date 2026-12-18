import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { AppUpdateChange, AppUpdateStatus } from '@/shared/types';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

/** 탭을 오래 켜 두어도 새 버전을 알 수 있게 가끔 다시 본다. 서버가 10분 동안 결과를 들고 있다. */
const STATUS_POLL_MS = 15 * 60 * 1000;

const readSkippedVersion = (): string | null => {
  const value = readUserPreference<unknown>('skippedAppVersion', null);
  return typeof value === 'string' && value ? value : null;
};

/** 바뀐 내용을 업데이트 창이 그리는 마크다운 목록으로 만든다. */
export function buildReleaseNotes(changes: AppUpdateChange[]): string {
  return changes
    .map((change) => [
      `- ${change.subject}`,
      ...change.details.map((detail) => `  - ${detail}`),
    ].join('\n'))
    .join('\n');
}

/**
 * ai-cli 새 버전 상태. 사이드바 알림과 설정의 업데이트 탭이 함께 쓴다.
 *
 * `shouldRecommend` 는 새 버전이 있고 사용자가 그 버전을 건너뛰지 않았을 때만 참이다.
 * 건너뛴 버전보다 더 새 버전이 나오면 다시 권한다. 건너뛴 버전은 사용자 설정에 두어
 * 다른 기기에서도 같다.
 */
export function useAppUpdateStatus() {
  const [status, setStatus] = useState<AppUpdateStatus | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [skippedVersion, setSkippedVersion] = useState<string | null>(readSkippedVersion);

  const refresh = useCallback(async (force = false) => {
    setIsChecking(true);
    try {
      const response = await api.system.updateStatus(force);
      if (response.ok) {
        setStatus((await response.json()) as AppUpdateStatus);
      }
    } catch {
      // 확인하지 못한 것은 새 버전이 없다는 뜻이 아니다. 예전 결과를 그대로 둔다.
    } finally {
      setIsChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => subscribeToUserPreferences(() => setSkippedVersion(readSkippedVersion())), []);

  const skipVersion = useCallback((version: string | null) => {
    writeUserPreference('skippedAppVersion', version ?? '');
    setSkippedVersion(version);
  }, []);

  const latestVersion = status?.latestVersion ?? null;
  const isSkipped = Boolean(latestVersion && skippedVersion === latestVersion);
  const shouldRecommend = Boolean(status?.updateAvailable && !isSkipped);

  return { status, isChecking, refresh, skippedVersion, isSkipped, shouldRecommend, skipVersion };
}
