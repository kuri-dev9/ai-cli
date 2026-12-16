import { useCallback, useSyncExternalStore } from 'react';

import type { ChartFrequency, ChartSettings } from '@/shared/types';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

const PREFERENCE_KEY = 'chartSettings';
const FREQUENCIES: ChartFrequency[] = ['less', 'normal', 'more'];

const readStored = (): Partial<Record<keyof ChartSettings, unknown>> => {
  const stored = readUserPreference<unknown>(PREFERENCE_KEY, null);
  return typeof stored === 'object' && stored !== null ? stored : {};
};

// 값을 따로 구독한다. 객체를 만들어 돌려주면 매번 새 참조라 끝없이 다시 렌더된다.
// 기본값은 서버의 readChartPrompt 와 같아야 한다.
const readEnabled = (): boolean => readStored().enabled !== false;
const readFrequency = (): ChartFrequency => {
  const { frequency } = readStored();
  return FREQUENCIES.find((known) => known === frequency) ?? 'normal';
};

/**
 * 답변 속 차트를 켤지와 얼마나 자주 쓸지. settings 모듈이 고치고, charts 모듈이
 * 꺼져 있으면 차트 대신 표를 보이는 데 쓴다. AI 에게 주는 안내는 서버가 같은 값을 읽어 정한다.
 */
export function useChartSettings(): [ChartSettings, (updates: Partial<ChartSettings>) => void] {
  const enabled = useSyncExternalStore(subscribeToUserPreferences, readEnabled, readEnabled);
  const frequency = useSyncExternalStore(subscribeToUserPreferences, readFrequency, readFrequency);
  const update = useCallback((updates: Partial<ChartSettings>) => {
    writeUserPreference(PREFERENCE_KEY, { enabled: readEnabled(), frequency: readFrequency(), ...updates });
  }, []);
  return [{ enabled, frequency }, update];
}
