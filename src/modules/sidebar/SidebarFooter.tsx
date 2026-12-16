import { useState } from 'react';
import { Settings, ArrowUpCircle, AlertTriangle, RotateCw } from 'lucide-react';
import type { TFunction } from 'i18next';

import { MiniPlayer } from '@/modules/media-library';
import { IS_PLATFORM } from '@/shared/utils';
import { api, readApiJson } from '@/shared/api';
import type { AgentSdkUpdate, ReleaseInfo, ServerRestartState } from '@/shared/types';
import { AgentSdkUpdateBanner } from '@/modules/sidebar/AgentSdkUpdateBanner';
import { McpUpdateBanner } from '@/modules/sidebar/McpUpdateBanner';
import { UpdateNotice } from '@/modules/sidebar/UpdateNotice';

type SidebarFooterProps = {
  updateAvailable: boolean;
  restartRequired: boolean;
  agentSdkUpdates: AgentSdkUpdate[];
  serverRestart: ServerRestartState;
  /** 재시작하면 끊길 대화 수. 확인창에 적는다. */
  busySessionCount: number;
  /** 설치·재시작을 누른 결과가 바로 보이도록 서버 상태를 다시 읽는다. */
  onSystemStateChanged: () => Promise<void>;
  releaseInfo: ReleaseInfo | null;
  latestVersion: string | null;
  currentVersion: string;
  onShowVersionModal: () => void;
  onShowSettings: () => void;
  t: TFunction;
};

/** Rendered by SidebarContent at the bottom of the panel for settings and update status. */
export default function SidebarFooter({
  updateAvailable,
  restartRequired,
  agentSdkUpdates,
  serverRestart,
  busySessionCount,
  onSystemStateChanged,
  releaseInfo,
  latestVersion,
  currentVersion,
  onShowVersionModal,
  onShowSettings,
  t,
}: SidebarFooterProps) {
  // 재시작 요청이 거절된 이유. 서버 상태에는 남지 않는다.
  const [restartError, setRestartError] = useState<string | null>(null);
  // 실패 기록은 다음 재시작까지 서버에 남는다. 읽고 닫은 것은 이 탭에서 다시 띄우지 않는다.
  const [isRestartFailureClosed, setIsRestartFailureClosed] = useState(false);

  const restartServer = async () => {
    const message = busySessionCount > 0
      ? t('version.restart.confirmBusy', { count: busySessionCount })
      : t('version.restart.confirm');
    if (!window.confirm(message)) return;
    setRestartError(null);
    setIsRestartFailureClosed(false);
    try {
      await readApiJson(await api.system.restart());
      await onSystemStateChanged();
    } catch (caught) {
      setRestartError(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const isRestarting = serverRestart.status === 'running';
  const restartFailure = restartError ?? (serverRestart.status === 'failed' ? t('version.restart.failedHint') : null);
  const restartButton = serverRestart.available && (
    <button
      type="button"
      disabled={isRestarting}
      title={t('version.restart.action')}
      aria-label={t('version.restart.action')}
      onClick={() => void restartServer()}
      className="flex-shrink-0 rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:opacity-50"
    >
      <RotateCw className={isRestarting ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
    </button>
  );
  return (
    <div className="flex-shrink-0" style={{ paddingBottom: 'env(safe-area-inset-bottom, 0)' }}>
      {/* 미디어 패널에서 틀어 둔 곡. 어느 프로젝트에 있든 여기서 보고 넘긴다. */}
      <MiniPlayer />
      {/* Restart-required banner: the running server version differs from the
          installed/frontend version (updated but not restarted). */}
      {restartRequired && (
        <>
          <div className="nav-divider" />
          <div className="px-2 py-1.5 md:px-2 md:py-1.5">
            <div className="flex items-center gap-2.5 rounded-lg border border-amber-300/60 bg-amber-50/80 px-2.5 py-2 dark:border-amber-700/40 dark:bg-amber-900/15">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 text-amber-500 dark:text-amber-400" />
              <span className="min-w-0 flex-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                {t('version.restartRequired')}
              </span>
            </div>
          </div>
        </>
      )}

      {/* 에이전트 SDK 새 버전. watchdog 이 하루에 한 번 확인하고, 설치는 여기서 한다. */}
      <AgentSdkUpdateBanner
        updates={agentSdkUpdates}
        onChanged={onSystemStateChanged}
        onRestart={serverRestart.available && !isRestarting ? () => void restartServer() : undefined}
        t={t}
      />

      {/* 직접 만든 MCP 서버의 새 버전. 관리 규격을 지원하는 서버만 나온다. */}
      <McpUpdateBanner t={t} />

      {(isRestarting || (restartFailure && !isRestartFailureClosed)) && (
        <div className="px-2 py-1.5">
          <UpdateNotice
            status={isRestarting ? 'running' : 'failed'}
            title={t(isRestarting ? 'version.restart.running' : 'version.restart.failed')}
            details={[isRestarting ? t('version.restart.runningHint') : restartFailure]}
            close={isRestarting ? undefined : { label: t('version.agentSdk.close'), onClick: () => setIsRestartFailureClosed(true) }}
          />
        </div>
      )}

      {/* Update banner */}
      {updateAvailable && (
        <>
          <div className="nav-divider" />
          {/* Desktop update */}
          <div className="hidden px-2 py-1.5 md:block">
            <button
              className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-blue-50/80 dark:hover:bg-blue-900/15"
              onClick={onShowVersionModal}
            >
              <div className="relative flex-shrink-0">
                <ArrowUpCircle className="h-4 w-4 text-blue-500 dark:text-blue-400" />
                <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
              </div>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-sm font-normal text-blue-600 dark:text-blue-300">
                  {releaseInfo?.title || `v${latestVersion}`}
                </span>
                <span className="text-[10px] text-blue-500/70 dark:text-blue-400/60">
                  {t('version.updateAvailable')}
                </span>
              </div>
            </button>
          </div>

          {/* Mobile update */}
          <div className="px-3 py-2 md:hidden">
            <button
              className="flex h-11 w-full items-center gap-3 rounded-xl border border-blue-200/60 bg-blue-50/80 px-3.5 transition-all active:scale-[0.98] dark:border-blue-700/40 dark:bg-blue-900/15"
              onClick={onShowVersionModal}
            >
              <div className="relative flex-shrink-0">
                <ArrowUpCircle className="h-4 w-4 text-blue-500 dark:text-blue-400" />
                <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
              </div>
              <div className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-normal text-blue-600 dark:text-blue-300">
                  {releaseInfo?.title || `v${latestVersion}`}
                </span>
                <span className="text-xs text-blue-500/70 dark:text-blue-400/60">
                  {t('version.updateAvailable')}
                </span>
              </div>
            </button>
          </div>
        </>
      )}

      {/* Settings */}
      <div className="nav-divider" />

      {/* Desktop settings */}
      <div className="hidden items-center gap-1 px-2 py-1.5 md:flex">
        <button
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
          onClick={onShowSettings}
        >
          <Settings className="h-3.5 w-3.5" />
          <span className="text-sm">{t('actions.settings')}</span>
        </button>
        {restartButton}
      </div>

      {/* Desktop version brand line (OSS mode only) */}
      {!IS_PLATFORM && (
        <div className="hidden px-3 py-2 text-center md:block">
          {/* 원본 저장소로 가던 링크였다. 상단 배지가 이제 사용자 저장소를 가리키므로
              여기서 남의 저장소로 보내면 혼란스럽다. 출처 고지는 README 와
              docs/local/UPSTREAM.md 에 남아 있다. */}
          <span className="text-[10px] text-muted-foreground/40">
            AI-CLI v{currentVersion} – {t('branding.openSource')}
          </span>
        </div>
      )}

      {/* Mobile settings */}
      <div className="flex items-center gap-2 px-3 pb-3 pt-3 md:hidden">
        <button
          className="flex h-10 min-w-0 flex-1 items-center gap-3 rounded-xl bg-muted/40 px-3.5 transition-all hover:bg-muted/60 active:scale-[0.98]"
          onClick={onShowSettings}
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-background/80">
            <Settings className="h-4 w-4 text-muted-foreground" />
          </div>
          <span className="text-sm font-normal text-foreground">{t('actions.settings')}</span>
        </button>
        {restartButton}
      </div>
    </div>
  );
}
