import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

/** 대화 본문과 입력창이 함께 쓰는 폭. 화면이 이보다 좁으면 화면에 맞춘다. */
export type ChatWidthId = 'normal' | 'wide' | 'full';

const CHAT_WIDTHS: Record<ChatWidthId, string> = {
  normal: '54.25rem',
  wide: '66rem',
  full: '100%',
};

/** 설정 선택 상자의 순서. */
export const CHAT_WIDTH_IDS: readonly ChatWidthId[] = ['normal', 'wide', 'full'];

const PREFERENCE_KEY = 'chatWidth';

/** 저장된 폭. 고른 적이 없거나 모르는 값이면 '넓게'. */
export function readChatWidth(): ChatWidthId {
  const stored = readUserPreference<unknown>(PREFERENCE_KEY, null);
  return CHAT_WIDTH_IDS.find((id) => id === stored) ?? 'wide';
}

export function writeChatWidth(width: ChatWidthId): void {
  writeUserPreference(PREFERENCE_KEY, width);
}

/**
 * 저장된 폭을 문서에 입히고 이후 변경도 따라간다. `main.tsx` 가 렌더 전에 한 번 부른다.
 * CSS 변수 하나(`max-w-chat` 이 읽는다)만 바꾸므로 대화를 다시 렌더하지 않는다.
 */
export function startChatWidthSync(): () => void {
  const apply = () => {
    document.documentElement.style.setProperty('--chat-max-width', CHAT_WIDTHS[readChatWidth()]);
  };
  apply();
  return subscribeToUserPreferences(apply);
}
