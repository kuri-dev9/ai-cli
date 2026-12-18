import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, Loader2, RefreshCw, RotateCcw, SkipForward } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { api } from '@/shared/api';
import { APP_VERSION } from '@/shared/constants';
import { useAppUpdateStatus } from '@/shared/hooks/useAppUpdateStatus';
import type { AppUpdateChange } from '@/shared/types';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';

/** 재시작을 기다리는 동안 서버가 다시 떴는지 보는 간격. */
const RESTART_POLL_MS = 3000;

type ServerHealth = {
  version: string | null;
  canRestart: boolean;
};

type UpdatePhase = 'idle' | 'updating' | 'updated' | 'failed' | 'restarting';

const readHealth = async (): Promise<ServerHealth | null> => {
  try {
    const response = await fetch('/health');
    if (!response.ok) return null;
    const data = (await response.json()) as { version?: unknown; serverRestart?: { available?: unknown } };
    return {
      version: typeof data.version === 'string' ? data.version : null,
      canRestart: data.serverRestart?.available === true,
    };
  } catch {
    return null;
  }
};

/** 바뀐 내용 한 줄. 커밋 제목과 본문의 짧은 설명을 보여 준다. */
function ChangeItem({ change }: { change: AppUpdateChange }) {
  return (
    <li className="space-y-1">
      <div className="text-sm text-foreground">{change.subject}</div>
      {change.details.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
          {change.details.map((detail) => <li key={detail}>{detail}</li>)}
        </ul>
      )}
    </li>
  );
}

/**
 * 설정의 "업데이트" 탭. 지금 버전과 저장소의 버전을 보여 주고, 새 버전이 있으면 바뀐 내용과
 * 함께 업데이트를 권한다. 그 버전을 건너뛸 수 있고, 업데이트 뒤에는 서버 재시작까지 이어진다.
 */
export default function UpdateSettingsTab() {
  const { t, i18n } = useTranslation('settings');
  const { status, isChecking, refresh, isSkipped, skipVersion } = useAppUpdateStatus();
  // 지금 돌고 있는 서버의 버전과, 화면에서 재시작할 수 있는지.
  const [health, setHealth] = useState<ServerHealth | null>(null);
  // 업데이트·재시작 진행 단계.
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  // 업데이트 명령의 출력이나 실패 이유.
  const [log, setLog] = useState('');
  // 재시작을 걸 때 돌던 버전. 이 값과 달라지면 새 서버가 뜬 것이다.
  const restartFromVersionRef = useRef<string | null>(null);

  const loadHealth = useCallback(async () => {
    const next = await readHealth();
    if (next) setHealth(next);
    return next;
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  // 재시작을 걸면 서버가 내려갔다가 새 버전으로 돌아온다. 돌아오면 새 화면을 받으려고 새로고침한다.
  useEffect(() => {
    if (phase !== 'restarting') return;
    const startedVersion = restartFromVersionRef.current;
    const timer = setInterval(() => {
      void readHealth().then((next) => {
        if (next?.version && next.version !== startedVersion) {
          window.location.reload();
        }
      });
    }, RESTART_POLL_MS);
    return () => clearInterval(timer);
  }, [phase]);

  const handleUpdate = useCallback(async () => {
    setPhase('updating');
    setLog('');
    try {
      const response = await api.system.update();
      const data = (await response.json().catch(() => null)) as { success?: boolean; output?: string; error?: string } | null;
      if (response.ok && data?.success !== false) {
        setLog(data?.output ?? '');
        setPhase('updated');
        await Promise.all([refresh(true), loadHealth()]);
        return;
      }
      setLog(data?.error ?? t('update.failed'));
      setPhase('failed');
    } catch (error) {
      setLog(error instanceof Error ? error.message : String(error));
      setPhase('failed');
    }
  }, [loadHealth, refresh, t]);

  const handleRestart = useCallback(async () => {
    try {
      const response = await api.system.restart();
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: { message?: string } | string } | null;
        const message = typeof data?.error === 'string' ? data.error : data?.error?.message;
        setLog(message ?? t('update.restartFailed'));
        setPhase('failed');
        return;
      }
      restartFromVersionRef.current = health?.version ?? null;
      setPhase('restarting');
    } catch (error) {
      setLog(error instanceof Error ? error.message : String(error));
      setPhase('failed');
    }
  }, [health?.version, t]);

  const latestVersion = status?.latestVersion ?? null;
  const installedVersion = status?.installedVersion ?? null;
  const runningVersion = health?.version ?? null;
  // 파일은 새 버전인데 서버는 예전 코드로 돌고 있다. 재시작해야 적용된다.
  const needsRestart = Boolean(runningVersion && installedVersion && runningVersion !== installedVersion);
  const checkedAt = status?.checkedAt
    ? new Date(status.checkedAt).toLocaleString(i18n.language)
    : null;

  return (
    <div className="space-y-8">
      <SettingsSection title={t('update.versions')} description={t('update.description')}>
        <SettingsCard divided>
          <SettingsRow label={t('update.screenVersion')} description={t('update.screenVersionHint')}>
            <span className="font-mono text-sm">{APP_VERSION}</span>
          </SettingsRow>
          <SettingsRow label={t('update.runningVersion')} description={t('update.runningVersionHint')}>
            <span className="font-mono text-sm">{runningVersion ?? '—'}</span>
          </SettingsRow>
          <SettingsRow label={t('update.installedVersion')} description={t('update.installedVersionHint')}>
            <span className="font-mono text-sm">{installedVersion ?? '—'}</span>
          </SettingsRow>
          <SettingsRow
            label={t('update.latestVersion')}
            description={checkedAt ? t('update.checkedAt', { time: checkedAt }) : t('update.latestVersionHint')}
          >
            <div className="flex items-center gap-3">
              <span className="font-mono text-sm">{latestVersion ?? '—'}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void refresh(true)}
                disabled={isChecking}
                aria-label={t('update.checkNow')}
              >
                {isChecking ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                {t('update.checkNow')}
              </Button>
            </div>
          </SettingsRow>
        </SettingsCard>

        {status && !status.supported && (
          <p className="text-sm text-muted-foreground">{t('update.unsupported')}</p>
        )}
        {status?.error && (
          <p className="text-sm text-red-600 dark:text-red-400">{t('update.checkFailed', { error: status.error })}</p>
        )}
      </SettingsSection>

      {needsRestart && phase === 'idle' && (
        <SettingsCard className="flex flex-wrap items-center justify-between gap-3 border-amber-300 bg-amber-50 px-4 py-3 dark:border-amber-800 dark:bg-amber-950/30">
          <span className="text-sm text-amber-800 dark:text-amber-200">
            {t('update.restartNeeded', { version: installedVersion })}
          </span>
          {health?.canRestart && (
            <Button size="sm" onClick={() => void handleRestart()}>
              <RotateCcw />
              {t('update.restartNow')}
            </Button>
          )}
        </SettingsCard>
      )}

      {status?.updateAvailable && latestVersion ? (
        <SettingsSection title={t('update.newVersion')}>
          <SettingsCard
            className={isSkipped
              ? 'space-y-4 p-4'
              : 'space-y-4 border-blue-300 bg-blue-50/60 p-4 dark:border-blue-800 dark:bg-blue-950/30'}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <ArrowUpCircle className={isSkipped ? 'mt-0.5 h-5 w-5 text-muted-foreground' : 'mt-0.5 h-5 w-5 text-blue-600 dark:text-blue-400'} />
                <div>
                  <div className="text-sm font-semibold text-foreground">
                    {isSkipped
                      ? t('update.skipped', { version: latestVersion })
                      : t('update.recommend', { version: latestVersion })}
                  </div>
                  <div className="mt-0.5 text-sm text-muted-foreground">
                    {isSkipped ? t('update.skippedHint') : t('update.recommendHint', { count: status.behindCount })}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {isSkipped ? (
                  <Button variant="outline" size="sm" onClick={() => skipVersion(null)}>
                    {t('update.unskip')}
                  </Button>
                ) : (
                  <>
                    <Button variant="outline" size="sm" onClick={() => skipVersion(latestVersion)} disabled={phase === 'updating'}>
                      <SkipForward />
                      {t('update.skip')}
                    </Button>
                    <Button size="sm" onClick={() => void handleUpdate()} disabled={phase === 'updating' || phase === 'restarting'}>
                      {phase === 'updating' ? <Loader2 className="animate-spin" /> : <ArrowUpCircle />}
                      {phase === 'updating' ? t('update.updating') : t('update.updateNow')}
                    </Button>
                  </>
                )}
              </div>
            </div>

            {status.changes.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {t('update.changes')}
                </div>
                <ul className="max-h-72 space-y-3 overflow-y-auto pr-1">
                  {status.changes.map((change) => <ChangeItem key={change.hash} change={change} />)}
                </ul>
              </div>
            )}
          </SettingsCard>
        </SettingsSection>
      ) : (
        status?.supported && latestVersion && !status.error && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400" />
            {t('update.upToDate')}
          </div>
        )
      )}

      {phase !== 'idle' && (
        <SettingsCard className="space-y-3 p-4">
          <div className="text-sm font-medium text-foreground">
            {phase === 'updating' && t('update.updating')}
            {phase === 'updated' && t('update.updated')}
            {phase === 'failed' && t('update.failed')}
            {phase === 'restarting' && t('update.restarting')}
          </div>
          {phase === 'updated' && (
            health?.canRestart ? (
              <Button size="sm" onClick={() => void handleRestart()}>
                <RotateCcw />
                {t('update.restartNow')}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">{t('update.restartManually')}</p>
            )
          )}
          {log && (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs text-muted-foreground">
              {log}
            </pre>
          )}
        </SettingsCard>
      )}
    </div>
  );
}
