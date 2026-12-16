import { useSyncExternalStore } from 'react';

import { subscribeToUserPreferences } from '@/shared/userSettings';
import type { OptionalTabId } from '@/shared/workspaceTabs';
import { readPinnedTabs } from '@/shared/workspaceTabs';

/** 상단에 꺼내 둔 탭. project-workspace 는 탭 줄을 그리는 데, settings 는 고르는 화면에 쓴다. */
export function usePinnedTabs(): readonly OptionalTabId[] {
  return useSyncExternalStore(subscribeToUserPreferences, readPinnedTabs, readPinnedTabs);
}
