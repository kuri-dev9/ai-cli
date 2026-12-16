import { userPreferencesDb } from '@/modules/database/index.js';

/** 스킬을 끄고 켤 수 있는 CLI. 둘 다 설정 파일을 고치지 않고 실행할 때 끌 수 있다. */
export type SkillCli = 'claude' | 'codex';

/**
 * 이 사용자가 설정 → 스킬에서 꺼 둔 스킬 이름. Claude·Codex 런타임이 턴마다 읽어 CLI 에
 * 넘긴다. 사용자의 CLI 설정은 바꾸지 않으므로 이 앱이 시키는 실행에만 적용된다.
 */
export function readDisabledSkills(userId: string | number | null | undefined, provider: SkillCli): string[] {
  const id = Number(userId);
  if (!userId || !Number.isInteger(id)) return [];
  const stored = userPreferencesDb.getPreferences(id).disabledSkills as Partial<Record<SkillCli, unknown>> | null | undefined;
  const names = typeof stored === 'object' && stored !== null ? stored[provider] : null;
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string' && name.length > 0) : [];
}
