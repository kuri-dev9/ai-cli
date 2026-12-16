import { useSyncExternalStore } from 'react';

import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

const PREFERENCE_KEY = 'mcpDescriptions';
const NONE: Record<string, string> = {};

/** 저장소가 같은 객체를 돌려주므로 그대로 구독해도 다시 그리기가 반복되지 않는다. */
const readDescriptions = (): Record<string, string> => {
  const stored = readUserPreference<unknown>(PREFERENCE_KEY, null);
  return typeof stored === 'object' && stored !== null ? stored as Record<string, string> : NONE;
};

/** 편집 창이 처음 열릴 때 쓰는 값. */
export const readMcpDescription = (serverName: string): string => readDescriptions()[serverName] ?? '';

/**
 * 사용자가 적은 설명을 저장한다. CLI 설정 파일에는 설명 칸이 없어 계정 설정에 두고, 여러 CLI 에
 * 등록된 같은 서버가 함께 쓰도록 이름으로 묶는다. 빈 글이면 지운다(서버가 알려 준 설명으로 돌아간다).
 */
export function writeMcpDescription(serverName: string, description: string): void {
  const { [serverName]: _previous, ...rest } = readDescriptions();
  const text = description.trim();
  writeUserPreference(PREFERENCE_KEY, text ? { ...rest, [serverName]: text } : rest);
}

/** McpServers 가 카드마다 보이는 설명. */
export function useMcpDescriptions(): Record<string, string> {
  return useSyncExternalStore(subscribeToUserPreferences, readDescriptions, readDescriptions);
}
