/**
 * 사이드바 밖에서 세션을 보관함으로 옮겼을 때 알리는 창 이벤트. `detail` 은
 * 세션 id 다. 사이드바는 `session_upserted` 만 받아 목록을 고치므로, 보관한
 * 쪽이 이것을 쏴야 그 행이 목록에서 바로 빠진다.
 */
export const SESSION_ARCHIVED_EVENT = 'session-archived';

export function announceSessionArchived(sessionId: string): void {
  window.dispatchEvent(new CustomEvent<string>(SESSION_ARCHIVED_EVENT, { detail: sessionId }));
}

/**
 * 채팅 밖에서 지금 대화의 입력창에 글을 넣어 달라고 알리는 창 이벤트. `detail` 은
 * 넣을 글이다. 플러그인 탭이 쏘고 chat 모듈의 입력창이 받는다. 보내지는 않는다.
 */
export const COMPOSER_INSERT_EVENT = 'composer:insert';

export function insertIntoComposer(text: string): void {
  window.dispatchEvent(new CustomEvent<string>(COMPOSER_INSERT_EVENT, { detail: text }));
}

/**
 * 설정에서 Claude 계정이나 로컬 모델을 바꿨을 때 알리는 창 이벤트. 새 대화 화면이
 * 받아 고를 수 있는 목록을 다시 읽는다.
 */
export const CLAUDE_ACCOUNTS_CHANGED_EVENT = 'claude-accounts:changed';

export function announceClaudeAccountsChanged(): void {
  window.dispatchEvent(new Event(CLAUDE_ACCOUNTS_CHANGED_EVENT));
}
