import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { Project, ProjectSession } from '@/shared/types';

/**
 * 프로젝트 트리는 페이지 밖의 부모를 세션 요약의 `forkAncestors` 로 그린다.
 * 그래서 지우기·이름 바꾸기·새로 들어온 행이 조상 정보에도 반영되어야 한다.
 */

const projectsResponse = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    projects: () => projectsResponse(),
    projectTaskmaster: () => Promise.resolve({ ok: false }),
    sessionDetails: () => Promise.resolve({ ok: false }),
    projectSessions: () => Promise.resolve({ ok: false }),
  },
}));

type ServerEventListener = (event: Record<string, unknown>) => void;
const listeners = new Set<ServerEventListener>();
const emit = (event: Record<string, unknown>) => {
  for (const listener of listeners) listener(event);
};

const root: ProjectSession = { id: 'root', summary: 'Original', provider: 'claude', forkedFromSessionId: null };
const middle: ProjectSession = { id: 'middle', summary: 'Middle', provider: 'claude', forkedFromSessionId: 'root' };
const leaf: ProjectSession = {
  id: 'leaf', summary: 'Leaf', provider: 'claude', forkedFromSessionId: 'middle', forkAncestors: [middle, root],
};
const project: Project = {
  projectId: 'project', displayName: 'Project', path: '/repo', fullPath: '/repo', isStarred: false,
  sessions: [leaf], sessionMeta: { total: 3, hasMore: true },
};
const projectPayload = { projectId: 'project', path: '/repo', fullPath: '/repo', displayName: 'Project', isStarred: false };

const start = async () => {
  const { useProjectsState } = await import('@/modules/project-workspace/hooks/useProjectsState');
  const hook = renderHook(() => useProjectsState({
    sessionId: undefined,
    navigate: vi.fn() as never,
    subscribe: (listener: ServerEventListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isMobile: false,
    isSessionProcessing: () => false,
  }));
  await waitFor(() => assert.equal(hook.result.current.projects.length, 1));
  return hook.result;
};

beforeEach(() => {
  localStorage.clear();
  listeners.clear();
  projectsResponse.mockReset();
  projectsResponse.mockResolvedValue({ ok: true, json: async () => [project] });
});

afterEach(() => {
  vi.resetModules();
});

test('페이지 밖 조상을 지우면 조상 정보에서도 빠지고 독립된 포크는 남는다', async () => {
  const result = await start();
  act(() => result.current.handleSessionDelete('middle'));
  const [current] = result.current.projects;
  assert.deepEqual(current.sessions?.map((session) => session.id), ['leaf']);
  assert.deepEqual(current.sessionMeta, { total: 2, hasMore: true });
  assert.deepEqual(current.sessions?.[0].forkAncestors?.map((ancestor) => ancestor.id), ['root']);
});

test('조상의 이름이 바뀐 알림은 조상 정보에도 반영된다', async () => {
  const result = await start();
  act(() => emit({
    kind: 'session_upserted', sessionId: 'leaf', providerSessionId: 'native-leaf', provider: 'claude',
    session: { ...leaf },
    project: projectPayload,
  }));
  act(() => emit({
    kind: 'session_upserted', sessionId: 'root', providerSessionId: 'native-root', provider: 'claude',
    session: { ...root, summary: 'Renamed source' },
    project: projectPayload,
  }));
  const [current] = result.current.projects;
  const leafRow = current.sessions?.find((session) => session.id === 'leaf');
  assert.equal(leafRow?.forkAncestors?.find((ancestor) => ancestor.id === 'root')?.summary, 'Renamed source');
});

test('조상으로만 알던 대화가 새로 들어와도 total 을 늘리지 않는다', async () => {
  const result = await start();
  act(() => emit({
    kind: 'session_upserted', sessionId: 'root', providerSessionId: 'native-root', provider: 'claude',
    session: { ...root, summary: 'Fresh source' },
    project: projectPayload,
  }));
  const [current] = result.current.projects;
  assert.equal(current.sessionMeta?.total, 3);
  assert.deepEqual(current.sessions?.map((session) => session.id), ['root', 'leaf']);
});
