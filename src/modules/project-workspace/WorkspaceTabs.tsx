import { MessageSquare, Terminal, Folder, GitBranch, ClipboardCheck, MonitorPlay, MoreHorizontal, type LucideIcon } from 'lucide-react';
import { Fragment } from 'react';
import type { Dispatch, KeyboardEvent, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { ActionMenu, Tooltip, PillBar, Pill } from '@/shared/ui';
import type { AppTab } from '@/shared/types';
import { usePinnedTabs } from '@/shared/hooks/usePinnedTabs';
import { OPTIONAL_TAB_IDS } from '@/shared/workspaceTabs';
import { usePlugins,PluginIcon } from '@/modules/plugins';

type WorkspaceTabsProps = {
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  /** 오른쪽 절반에 열린 화면. 지금 탭과 함께 켜진 것으로 보인다. */
  sidePanel?: AppTab | null;
  shouldShowTasksTab: boolean;
  shouldShowBrowserTab: boolean;
};

type BuiltInTab = {
  kind: 'builtin';
  id: AppTab;
  labelKey: string;
  icon: LucideIcon;
};

type PluginTab = {
  kind: 'plugin';
  id: AppTab;
  label: string;
  pluginName: string;
  iconFile: string;
};

type TabDefinition = BuiltInTab | PluginTab;

const BASE_TABS: BuiltInTab[] = [
  { kind: 'builtin', id: 'chat',  labelKey: 'tabs.chat',  icon: MessageSquare },
  { kind: 'builtin', id: 'shell', labelKey: 'tabs.shell', icon: Terminal },
  { kind: 'builtin', id: 'files', labelKey: 'tabs.files', icon: Folder },
  { kind: 'builtin', id: 'git',   labelKey: 'tabs.git',   icon: GitBranch },
];

const BROWSER_TAB: BuiltInTab = {
  kind: 'builtin',
  id: 'browser',
  labelKey: 'tabs.browser',
  icon: MonitorPlay,
};

const TASKS_TAB: BuiltInTab = {
  kind: 'builtin',
  id: 'tasks',
  labelKey: 'tabs.tasks',
  icon: ClipboardCheck,
};

const isOptionalTab = (tab: BuiltInTab) => OPTIONAL_TAB_IDS.some((id) => id === tab.id);

/**
 * Rendered by WorkspaceHeader to show the built-in workspace tabs plus any enabled plugin tabs.
 * Shell·파일·소스 관리는 설정에서 꺼내 두지 않으면 끝의 `⋯` 안에 있고, 열려 있는 동안만 줄에 나온다.
 */
export default function WorkspaceTabs({
  activeTab,
  setActiveTab,
  sidePanel = null,
  shouldShowTasksTab,
  shouldShowBrowserTab,
}: WorkspaceTabsProps) {
  const { t } = useTranslation();
  const { plugins } = usePlugins();
  const pinnedTabs = usePinnedTabs();

  const isInBar = (tab: BuiltInTab) => (
    !isOptionalTab(tab)
    || pinnedTabs.some((id) => id === tab.id)
    || tab.id === activeTab
    || tab.id === sidePanel
  );
  const menuTabs = BASE_TABS.filter((tab) => !isInBar(tab));

  const builtInTabs: BuiltInTab[] = [
    ...BASE_TABS.filter(isInBar),
    ...(shouldShowBrowserTab ? [BROWSER_TAB] : []),
    ...(shouldShowTasksTab ? [TASKS_TAB] : []),
  ];

  const pluginTabs: PluginTab[] = plugins
    .filter((p) => p.enabled)
    .map((p) => ({
      kind: 'plugin',
      id: `plugin:${p.name}` as AppTab,
      label: p.displayName,
      pluginName: p.name,
      iconFile: p.icon,
    }));

  const tabs: TabDefinition[] = [...builtInTabs, ...pluginTabs];

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const tabList = event.currentTarget.closest('[role="tablist"]');
    if (!tabList) return;

    const tabButtons = Array.from(tabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const currentIndex = tabButtons.indexOf(event.currentTarget);
    let nextIndex: number;

    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabButtons.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabButtons.length - 1;
    else return;

    event.preventDefault();
    tabButtons[nextIndex]?.focus();
    tabButtons[nextIndex]?.click();
  };

  return (
    <PillBar className="min-w-max border border-border/40 bg-muted/50 shadow-inner shadow-black/[0.025] dark:shadow-black/10">
      <div
        role="tablist"
        aria-label={t('tabs.views', { defaultValue: 'Workspace views' })}
        className="inline-flex items-center gap-[2px]"
      >
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTab || tab.id === sidePanel;
          const displayLabel = tab.kind === 'builtin' ? t(tab.labelKey) : tab.label;

          return (
            <Fragment key={`${tab.id}-${index}`}>
              {index === builtInTabs.length && pluginTabs.length > 0 && (
                <span role="presentation" className="ml-1 flex shrink-0 items-center gap-2 pr-0.5 text-[11px] text-muted-foreground">
                  <span aria-hidden="true" className="h-4 w-px bg-border" />
                  {t('tabs.plugins')}
                </span>
              )}
              <Tooltip content={displayLabel} position="bottom">
                <Pill
                  role="tab"
                  aria-label={displayLabel}
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  isActive={isActive}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={handleTabKeyDown}
                  className="h-8 max-w-44 px-2.5 py-[5px]"
                >
                  {tab.kind === 'builtin' ? (
                    <tab.icon className="h-3.5 w-3.5 shrink-0" strokeWidth={isActive ? 2.2 : 1.8} />
                  ) : (
                    <PluginIcon
                      pluginName={tab.pluginName}
                      iconFile={tab.iconFile}
                      className="flex h-3.5 w-3.5 shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full"
                    />
                  )}
                  <span className={`${isActive ? 'inline max-w-28' : 'hidden'} truncate sm:max-w-36 lg:inline`}>
                    {displayLabel}
                  </span>
                </Pill>
              </Tooltip>
            </Fragment>
          );
        })}
      </div>
      {menuTabs.length > 0 && (
        <ActionMenu
          label={t('tabs.more')}
          icon={MoreHorizontal}
          iconOnly
          portal
          variant="ghost"
          triggerClassName="h-8 w-8 p-0 text-muted-foreground"
          items={menuTabs.map((tab) => ({
            key: tab.id,
            label: t(tab.labelKey),
            icon: tab.icon,
            onSelect: () => setActiveTab(tab.id),
          }))}
        />
      )}
    </PillBar>
  );
}
