import { useSyncExternalStore } from 'react';

import type { SkillCli } from '@/shared/types';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

const PREFERENCE_KEY = 'disabledSkills';

type DisabledSkills = Partial<Record<SkillCli, string[]>>;

const NONE: DisabledSkills = {};

/** 저장소가 같은 객체를 돌려주므로 그대로 구독해도 다시 그리기가 반복되지 않는다. */
const readDisabledSkills = (): DisabledSkills => {
  const stored = readUserPreference<unknown>(PREFERENCE_KEY, null);
  return typeof stored === 'object' && stored !== null ? stored as DisabledSkills : NONE;
};

/** 스킬 이름들을 끄거나 켠다. 서버가 같은 값을 읽어 다음 메시지부터 CLI 에 넘긴다. */
export function setSkillsDisabled(providers: SkillCli[], names: string[], disabled: boolean): void {
  const next: DisabledSkills = { ...readDisabledSkills() };
  for (const provider of providers) {
    const others = (next[provider] ?? []).filter((name) => !names.includes(name));
    next[provider] = disabled ? [...others, ...names] : others;
  }
  writeUserPreference(PREFERENCE_KEY, next);
}

/** CLI 별로 꺼 둔 스킬 이름. skills 모듈이 스위치를, chat 모듈이 스킬 메뉴를 맞추는 데 쓴다. */
export function useDisabledSkills(): DisabledSkills {
  return useSyncExternalStore(subscribeToUserPreferences, readDisabledSkills, readDisabledSkills);
}
