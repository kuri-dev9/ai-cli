import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { useChartSettings } from '@/shared/hooks/useChartSettings';
import type { ChartFrequency } from '@/shared/types';
import { Pill, PillBar } from '@/shared/ui';
import { cn } from '@/shared/utils';

const FREQUENCIES: ChartFrequency[] = ['less', 'normal', 'more'];

/** Rendered by AppearanceSettingsTab as its own box: whether answers may contain charts, and how readily. */
export default function ChartsSettings() {
  const { t } = useTranslation('settings');
  const [{ enabled, frequency }, updateChartSettings] = useChartSettings();

  return (
    <SettingsSection title={t('chartSettings.title')} description={t('chartSettings.description')}>
      <SettingsCard divided>
        <SettingsRow label={t('chartSettings.enabled')} description={t('chartSettings.enabledDescription')}>
          <SettingsToggle
            checked={enabled}
            onChange={(value) => updateChartSettings({ enabled: value })}
            ariaLabel={t('chartSettings.enabled')}
          />
        </SettingsRow>
        <SettingsRow
          label={t('chartSettings.frequency')}
          description={t(`chartSettings.frequencyDescription.${frequency}`)}
          className={cn('flex-col items-stretch sm:flex-row sm:items-center', !enabled && 'opacity-50')}
        >
          <PillBar role="group" aria-label={t('chartSettings.frequency')}>
            {FREQUENCIES.map((option) => (
              <Pill
                key={option}
                isActive={frequency === option}
                aria-pressed={frequency === option}
                disabled={!enabled}
                onClick={() => updateChartSettings({ frequency: option })}
              >
                {t(`chartSettings.frequencyOption.${option}`)}
              </Pill>
            ))}
          </PillBar>
        </SettingsRow>
      </SettingsCard>
      <p className="text-xs text-muted-foreground">{t('chartSettings.note')}</p>
    </SettingsSection>
  );
}
