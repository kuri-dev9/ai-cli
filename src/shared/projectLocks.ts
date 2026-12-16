import { useSyncExternalStore } from 'react';

import { api, readApiJson } from '@/shared/api';
import type { ProjectLocksState, ProjectLockTarget, ProjectSession } from '@/shared/types';

/**
 * 프로젝트·대화·그룹 잠금 현황과 잠금 창.
 *
 * 막는 일은 서버가 한다. 여기서는 어느 단추를 보일지 정하고, 사이드바·명령 팔레트처럼
 * 떨어져 있는 화면에서 같은 잠금 창을 연다.
 */
type Snapshot = ProjectLocksState & {
  /** 서버에서 현황을 한 번이라도 읽었는지. */
  isLoaded: boolean;
  target: ProjectLockTarget | null;
};

let snapshot: Snapshot = { isLoaded: false, locks: [], target: null };
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function update(next: Snapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function applyState({ locks }: ProjectLocksState): void {
  // 바뀐 것이 없으면 같은 배열을 지킨다. 이 값을 보고 대화 목록을 다시 받는 화면이 있다.
  const isSame = JSON.stringify(locks) === JSON.stringify(snapshot.locks);
  if (isSame && snapshot.isLoaded) return;
  update({ ...snapshot, isLoaded: true, locks: isSame ? snapshot.locks : locks });
}

/** 서버의 잠금 현황을 다시 읽는다. 실패하면 알던 값을 그대로 둔다. */
export async function refreshProjectLocks(): Promise<void> {
  try {
    applyState(await readApiJson<ProjectLocksState>(await api.projectLocks.get()));
  } catch (error) {
    console.error('Error fetching project locks:', error);
  }
}

/** 잠금을 바꾸는 요청을 보내고 응답으로 온 새 현황을 반영한다. 실패는 그대로 던진다. */
export async function changeProjectLocks(request: Promise<Response>): Promise<void> {
  applyState(await readApiJson<ProjectLocksState>(await request));
}

export const openProjectLock = (target: ProjectLockTarget) => update({ ...snapshot, target });
export const closeProjectLock = () => update({ ...snapshot, target: null });

/** 잠금 현황과 지금 열려 있는 잠금 창의 대상. */
export const useProjectLocks = () => useSyncExternalStore(subscribe, () => snapshot, () => snapshot);

/**
 * 이 대화를 열려면 풀어야 할 잠금. 열 수 있으면 null 이다.
 *
 * 대화 목록은 잠금 현황보다 늦게 새로 오고, 오래된 쪽은 아예 다시 받지 않는다.
 * 그래서 목록에 적힌 `lockKey` 보다 지금 잠금 현황을 먼저 본다.
 */
export function closedSessionLockKey(session: Pick<ProjectSession, 'id' | 'lockKey'>): string | null {
  const isClosed = (key: string) => snapshot.locks.some((lock) => lock.key === key && !lock.isUnlocked);
  const ownKey = `session:${session.id}`;
  if (isClosed(ownKey)) return ownKey;
  if (!session.lockKey) return null;
  return !snapshot.isLoaded || isClosed(session.lockKey) ? session.lockKey : null;
}
