import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { LLMProviderLogo } from '@/shared/ui';
import type { AppTab, Project, ProjectSession } from '@/shared/types';
import { usePlugins } from '@/modules/plugins';
import { getAgentMark, getSessionTitle } from '@/shared/utils';

type WorkspaceTitleProps = {
  activeTab: AppTab;
  selectedProject: Project;
  selectedSession: ProjectSession | null;
  shouldShowTasksTab: boolean;
};

function getTabTitle(activeTab: AppTab, shouldShowTasksTab: boolean, t: (key: string) => string, pluginDisplayName?: string) {
  if (activeTab.startsWith('plugin:') && pluginDisplayName) {
    return pluginDisplayName;
  }

  if (activeTab === 'files') {
    return t('mainContent.projectFiles');
  }

  if (activeTab === 'git') {
    return t('tabs.git');
  }

  if (activeTab === 'tasks' && shouldShowTasksTab) {
    return 'TaskMaster';
  }

  if (activeTab === 'browser') {
    return t('tabs.browser');
  }

  return t('misc.projectFallback');
}

/**
 * 대화의 주소. 서버의 `shortSessionId` 와 같은 규칙이다 — id 뒤쪽 8자리.
 * 다른 대화의 AI 에게 건네면 `[신호 @#번호]` 로 이 대화를 부를 수 있다.
 */
export function sessionAddress(sessionId: string): string {
  return `#${sessionId.replace(/-/g, '').slice(-8).toLowerCase()}`;
}

/** 대화 주소를 보여 주고, 누르면 `@#번호` 를 복사한다. */
function SessionAddressChip({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const address = sessionAddress(sessionId);
  const label = copied ? t('mainContent.sessionAddressCopied') : t('mainContent.copySessionAddress');

  return (
    <button
      type="button"
      title={label}
      aria-label={`${label} ${address}`}
      onClick={() => {
        void navigator.clipboard?.writeText(`@${address}`).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }).catch(() => undefined);
      }}
      className="ml-1.5 rounded px-1 font-mono text-[10px] text-muted-foreground/80 transition-colors hover:bg-muted hover:text-foreground"
    >
      {copied ? `✓ ${address}` : address}
    </button>
  );
}

/** Rendered by WorkspaceHeader to label the workspace with the active session or tab name. */
export default function WorkspaceTitle({
  activeTab,
  selectedProject,
  selectedSession,
  shouldShowTasksTab,
}: WorkspaceTitleProps) {
  const { t } = useTranslation();
  const { plugins } = usePlugins();

  const pluginDisplayName = activeTab.startsWith('plugin:')
    ? plugins.find((p) => p.name === activeTab.replace('plugin:', ''))?.displayName
    : undefined;

  const showSessionIcon = activeTab === 'chat' && Boolean(selectedSession);
  const showChatNewSession = activeTab === 'chat' && !selectedSession;

  return (
    <div className="scrollbar-hide flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
      {showSessionIcon && (
        <div className="flex h-5 w-5 flex-shrink-0 items-center justify-center">
          <LLMProviderLogo provider={getAgentMark(selectedSession?.__provider ?? 'claude', selectedSession?.isLocalModel)} className="h-4 w-4" />
        </div>
      )}

      <div className="min-w-0 flex-1">
        {activeTab === 'chat' && selectedSession ? (
          <div className="min-w-0">
            <h2 title={getSessionTitle(selectedSession)} className="truncate text-sm font-semibold leading-tight text-foreground">
              {getSessionTitle(selectedSession)}
            </h2>
            <div className="flex min-w-0 items-center text-[11px] leading-tight text-muted-foreground">
              <span className="truncate">{selectedProject.displayName}</span>
              <SessionAddressChip sessionId={selectedSession.id} />
            </div>
          </div>
        ) : showChatNewSession ? (
          <div className="min-w-0">
            <h2 className="text-base font-semibold leading-tight text-foreground">{t('mainContent.newSession')}</h2>
            <div className="truncate text-xs leading-tight text-muted-foreground">{selectedProject.displayName}</div>
          </div>
        ) : (
          <div className="min-w-0">
            <h2 className="text-sm font-semibold leading-tight text-foreground">
              {getTabTitle(activeTab, shouldShowTasksTab, t, pluginDisplayName)}
            </h2>
            <div className="truncate text-[11px] leading-tight text-muted-foreground">{selectedProject.displayName}</div>
          </div>
        )}
      </div>
    </div>
  );
}
