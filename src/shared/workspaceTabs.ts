import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

/** 자주 쓰지 않으면 상단 `⋯` 안에 넣어 두는 기본 탭. */
export type OptionalTabId = 'shell' | 'files' | 'git';

/** 상단과 `⋯`, 설정에서 보이는 순서. */
export const OPTIONAL_TAB_IDS: readonly OptionalTabId[] = ['shell', 'files', 'git'];

const PREFERENCE_KEY = 'pinnedWorkspaceTabs';

/** `useSyncExternalStore` 가 같은 값에 같은 참조를 받도록 직전 결과를 들고 있는다. */
let cachedTabs: readonly OptionalTabId[] = [];

/** 상단에 꺼내 둔 탭. 고른 적이 없으면 비어 있어 모두 `⋯` 안에 있다. */
export function readPinnedTabs(): readonly OptionalTabId[] {
  const stored = readUserPreference<unknown>(PREFERENCE_KEY, null);
  const next = Array.isArray(stored) ? OPTIONAL_TAB_IDS.filter((id) => stored.includes(id)) : [];
  if (next.join() !== cachedTabs.join()) {
    cachedTabs = next;
  }
  return cachedTabs;
}

export function setTabPinned(id: OptionalTabId, pinned: boolean): void {
  const current = readPinnedTabs();
  writeUserPreference(
    PREFERENCE_KEY,
    OPTIONAL_TAB_IDS.filter((tab) => (tab === id ? pinned : current.includes(tab))),
  );
}
