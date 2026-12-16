import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';
import { SKILLS_CHANGED_EVENT } from '@/shared/constants';
import { setSkillsDisabled, useDisabledSkills } from '@/shared/hooks/useDisabledSkills';
import type { LibrarySkill, ProviderSkillCreateEntryPayload, SkillCli, SkillContent, SkillLibraryListing } from '@/shared/types';

const readData = async <T,>(response: Response): Promise<T> => {
  const payload = await response.json().catch(() => null) as { success?: boolean; data?: T; error?: { message?: string } } | null;
  if (!response.ok || !payload?.success) {
    throw new Error(payload?.error?.message || `HTTP ${response.status}`);
  }
  return payload.data as T;
};

/** 끌 때 CLI 에 넘길 이름. 폴더 이름과 머리글의 이름이 다르면 CLI 마다 부르는 이름이 달라 둘 다 넘긴다. */
const switchNames = (skill: Pick<LibrarySkill, 'id' | 'name' | 'origin'>): string[] => {
  const directoryName = skill.origin === 'bundled' ? skill.name : skill.id.split('/').at(-1) || skill.name;
  return [...new Set([skill.name, directoryName])];
};

/** 설정 → 스킬 화면(SkillLibrary)의 목록과 고치는 작업. 고친 뒤에는 열린 채팅의 스킬 메뉴에도 알린다. */
export function useSkillLibrary() {
  // 서버가 준 목록. 처음 불러오기 전에는 null.
  const [listing, setListing] = useState<SkillLibraryListing | null>(null);
  // 목록을 불러오는 중인지. 새로고침 단추를 돌린다.
  const [isLoading, setIsLoading] = useState(false);
  // 목록을 불러오지 못한 이유.
  const [loadError, setLoadError] = useState<string | null>(null);
  const disabledSkills = useDisabledSkills();

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      setListing(await readData<SkillLibraryListing>(await api.skillLibrary.list()));
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const finishChange = useCallback(async () => {
    window.dispatchEvent(new Event(SKILLS_CHANGED_EVENT));
    await refresh();
  }, [refresh]);

  const isEnabled = useCallback((skill: LibrarySkill) => {
    const names = switchNames(skill);
    return !skill.providers.some((provider) => disabledSkills[provider]?.some((name) => names.includes(name)));
  }, [disabledSkills]);

  const setEnabled = useCallback((skill: LibrarySkill, enabled: boolean) => {
    setSkillsDisabled(skill.providers, switchNames(skill), !enabled);
  }, []);

  const read = useCallback(async (skill: LibrarySkill) => (
    readData<SkillContent>(await api.skillLibrary.read(skill.id))
  ), []);

  const update = useCallback(async (skill: LibrarySkill, changes: Pick<SkillContent, 'name' | 'description' | 'body'>) => {
    const wasEnabled = isEnabled(skill);
    const { id } = await readData<{ id: string }>(await api.skillLibrary.update({ id: skill.id, ...changes }));
    if (!wasEnabled) {
      // 이름으로 끄므로, 이름을 바꿔도 꺼진 채로 남게 옮긴다.
      setSkillsDisabled(skill.providers, switchNames(skill), false);
      setSkillsDisabled(skill.providers, switchNames({ ...skill, id, name: changes.name.trim() }), true);
    }
    await finishChange();
  }, [finishChange, isEnabled]);

  const create = useCallback(async (input: { entries: ProviderSkillCreateEntryPayload[]; providers: SkillCli[]; folder?: string }) => {
    await readData(await api.skillLibrary.create(input));
    await finishChange();
  }, [finishChange]);

  const remove = useCallback(async (skill: LibrarySkill) => {
    await readData(await api.skillLibrary.remove(skill.id));
    setSkillsDisabled(skill.providers, switchNames(skill), false);
    await finishChange();
  }, [finishChange]);

  const setEverywhere = useCallback(async (skill: LibrarySkill, provider: SkillCli, enabled: boolean) => {
    await readData(await api.skillLibrary.setEverywhere({ id: skill.id, provider, enabled }));
    await finishChange();
  }, [finishChange]);

  return { listing, isLoading, loadError, refresh, isEnabled, setEnabled, read, update, create, remove, setEverywhere };
}
