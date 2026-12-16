import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { usePinnedTabs } from '@/shared/hooks/usePinnedTabs';
import { OPTIONAL_TAB_IDS, setTabPinned } from '@/shared/workspaceTabs';

/** Rendered by AppearanceSettingsTab to pick which optional tabs stay in the top bar instead of its "⋯" menu. */
export default function WorkspaceTabsSettings() {
  const { t } = useTranslation(['settings', 'common']);
  const pinnedTabs = usePinnedTabs();

  return (
    <SettingsSection
      title={t('appearanceSettings.topTabs.title')}
      description={t('appearanceSettings.topTabs.description')}
    >
      <SettingsCard divided>
        {OPTIONAL_TAB_IDS.map((id) => {
          const label = t(`common:tabs.${id}`);
          return (
            <SettingsRow key={id} label={label} description={t(`appearanceSettings.topTabs.${id}`)}>
              <SettingsToggle
                checked={pinnedTabs.includes(id)}
                onChange={(pinned) => setTabPinned(id, pinned)}
                ariaLabel={label}
              />
            </SettingsRow>
          );
        })}
      </SettingsCard>
    </SettingsSection>
  );
}
