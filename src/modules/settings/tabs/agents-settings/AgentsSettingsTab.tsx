import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { AgentCategory, LocalModelCategory, AgentContextByProvider, AgentProvider, AgentSettingsProject, AgentSettingsTarget, ClaudePermissionsState, CodexPermissionMode, CursorPermissionsState, ProviderAuthStatus } from '@/shared/types';
import AgentCategoryContentSection from '@/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection';
import AgentCategoryTabsSection from '@/modules/settings/tabs/agents-settings/sections/AgentCategoryTabsSection';
import AgentSelectorSection from '@/modules/settings/tabs/agents-settings/sections/AgentSelectorSection';
import LocalModelsContent from '@/modules/settings/tabs/agents-settings/sections/content/LocalModelsContent';
import { ALL_PROVIDERS } from '@/shared/providerVisibility';
import { useEnabledProviders } from '@/shared/hooks/useEnabledProviders';

type ProviderAuthStatusByProvider = Record<AgentProvider, ProviderAuthStatus>;

type AgentsSettingsTabProps = {
  providerAuthStatus: ProviderAuthStatusByProvider;
  onProviderLogin: (provider: AgentProvider) => void;
  claudePermissions: ClaudePermissionsState;
  onClaudePermissionsChange: (value: ClaudePermissionsState) => void;
  cursorPermissions: CursorPermissionsState;
  onCursorPermissionsChange: (value: CursorPermissionsState) => void;
  codexPermissionMode: CodexPermissionMode;
  onCodexPermissionModeChange: (value: CodexPermissionMode) => void;
  projects: AgentSettingsProject[];
};

/** Rendered by Settings for the "agents" tab, hosting per-provider account, permission, MCP and skill settings. */
export default function AgentsSettingsTab({
  providerAuthStatus,
  onProviderLogin,
  claudePermissions,
  onClaudePermissionsChange,
  cursorPermissions,
  onCursorPermissionsChange,
  codexPermissionMode,
  onCodexPermissionModeChange,
  projects,
}: AgentsSettingsTabProps) {
  const [selectedAgent, setSelectedAgent] = useState<AgentSettingsTarget>('claude');
  const { t } = useTranslation('settings');
  const [selectedCategory, setSelectedCategory] = useState<AgentCategory>('account');
  // 로컬 모델의 탭. 다른 에이전트를 보고 돌아와도 보던 탭이 남는다.
  const [localCategory, setLocalCategory] = useState<LocalModelCategory>('models');
  const localTabs = useMemo<{ id: LocalModelCategory; label: string }[]>(() => [
    { id: 'models', label: t('agents.localModels.connected') },
    { id: 'omlx', label: 'oMLX' },
    { id: 'ollama', label: 'Ollama' },
    { id: 'llamacpp', label: 'llama.cpp' },
    { id: 'instructions', label: t('agents.localModels.instructions') },
  ], [t]);
  const visibleCategories = useMemo<AgentCategory[]>(() => (
    // Claude·Codex 스킬은 설정의 '스킬' 탭에서 함께 관리하고, opencode 는 올릴 자리가 없다.
    selectedAgent === 'cursor'
      ? ['account', 'permissions', 'mcp', 'skills']
      : ['account', 'permissions', 'mcp']
  ), [selectedAgent]);

  /**
   * 이 탭만은 꺼 둔 CLI 도 계속 보여준다. 채팅과 온보딩에서는 감추지만, 여기서
   * 감추면 한 번 끈 CLI 를 다시 켤 방법이 없어진다. 대신 꺼진 것은 흐리게 그린다.
   */
  const visibleAgents = useMemo<AgentProvider[]>(() => [...ALL_PROVIDERS], []);
  const enabledProviders = useEnabledProviders();
  const disabledAgents = useMemo<AgentProvider[]>(
    () => visibleAgents.filter((agent) => !enabledProviders.includes(agent)),
    [enabledProviders, visibleAgents],
  );

  const agentContextById = useMemo<AgentContextByProvider>(() => ({
    claude: {
      authStatus: providerAuthStatus.claude,
      onLogin: () => onProviderLogin('claude'),
    },
    cursor: {
      authStatus: providerAuthStatus.cursor,
      onLogin: () => onProviderLogin('cursor'),
    },
    codex: {
      authStatus: providerAuthStatus.codex,
      onLogin: () => onProviderLogin('codex'),
    },
    opencode: {
      authStatus: providerAuthStatus.opencode,
      onLogin: () => onProviderLogin('opencode'),
    },
  }), [
    onProviderLogin,
    providerAuthStatus.claude,
    providerAuthStatus.codex,
    providerAuthStatus.cursor,
    providerAuthStatus.opencode,
  ]);

  const categoryTabs = useMemo(() => visibleCategories.map((category) => ({
    id: category,
    label: {
      account: t('tabs.account'),
      permissions: t('tabs.permissions'),
      mcp: t('tabs.mcpServers'),
      skills: t('tabs.skills'),
    }[category],
  })), [t, visibleCategories]);

  useEffect(() => {
    if (!visibleCategories.includes(selectedCategory)) {
      setSelectedCategory(visibleCategories[0] ?? 'account');
    }
  }, [selectedCategory, visibleCategories]);

  return (
    <div className="-mx-4 -mb-4 -mt-2 flex min-h-[300px] min-w-0 flex-col overflow-hidden md:-mx-6 md:-mb-6 md:-mt-2 md:min-h-[500px]">
      <AgentSelectorSection
        agents={visibleAgents}
        disabledAgents={disabledAgents}
        selectedAgent={selectedAgent}
        onSelectAgent={setSelectedAgent}
        agentContextById={agentContextById}
      />

      {selectedAgent === 'local' ? (
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <AgentCategoryTabsSection tabs={localTabs} selected={localCategory} onSelect={setLocalCategory} />
          <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-3 md:p-4">
            <LocalModelsContent category={localCategory} />
          </div>
        </div>
      ) : (
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <AgentCategoryTabsSection tabs={categoryTabs} selected={selectedCategory} onSelect={setSelectedCategory} />

        <AgentCategoryContentSection
          selectedAgent={selectedAgent}
          selectedCategory={selectedCategory}
          agentContextById={agentContextById}
          claudePermissions={claudePermissions}
          onClaudePermissionsChange={onClaudePermissionsChange}
          cursorPermissions={cursorPermissions}
          onCursorPermissionsChange={onCursorPermissionsChange}
          codexPermissionMode={codexPermissionMode}
          onCodexPermissionModeChange={onCodexPermissionModeChange}
          projects={projects}
        />
      </div>
      )}
    </div>
  );
}
