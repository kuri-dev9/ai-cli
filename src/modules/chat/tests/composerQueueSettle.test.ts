import assert from 'node:assert/strict';

import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import type { PermissionMode, Project, ProjectSession } from '@/shared/types';

/**
 * 대기 글을 서버가 이미 보냈는데 카드가 "완료되면 전송됩니다"로 몇 초 남던 문제를
 * 지키는 테스트. 서버는 앞 턴이 끝나는 순간 대기 글을 꺼내 가므로, 화면도 턴이
 * 끝나는 순간 바로 확인해야 한다. 5초 주기 확인만 기다리면 안 된다.
 */

const serverQueue = vi.hoisted(() => ({
  items: [{ content: '다음에 보낼 글' }] as Array<{ content: string }>,
}));

vi.mock('@/shared/chatDrafts', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    hydrateChatDrafts: async () => undefined,
    readQueuedMessages: () => serverQueue.items,
    writeQueuedMessages: () => undefined,
  };
});

const PROJECT: Project = {
  projectId: 'project-1',
  displayName: 'Project One',
  fullPath: '/tmp/project-one',
};
const SESSION: ProjectSession = { id: 'session-queue' };

const renderComposer = () =>
  renderHook(
    ({ isLoading }: { isLoading: boolean }) =>
      useChatComposerState({
        selectedProject: PROJECT,
        selectedSession: SESSION,
        currentSessionId: SESSION.id,
        provider: 'claude',
        permissionMode: 'default',
        cyclePermissionMode: () => undefined,
        resolvePermissionModeForProvider: () => 'default' as PermissionMode,
        currentProviderModel: 'test-model',
        currentProviderEffort: 'medium',
        isLoading,
        canAbortSession: isLoading,
        tokenBudget: null,
        sendMessage: () => true,
        scrollToBottom: () => undefined,
        addMessage: () => undefined,
        setIsUserScrolledUp: () => undefined,
        setPendingPermissionRequests: () => undefined,
      }),
    { initialProps: { isLoading: true } },
  );

beforeEach(() => {
  serverQueue.items = [{ content: '다음에 보낼 글' }];
});

test('턴이 끝나 서버가 대기 글을 꺼내 가면 카드가 곧바로 사라진다', async () => {
  const view = renderComposer();
  assert.equal(view.result.current.queuedDrafts.length, 1);

  // 서버가 앞 턴이 끝나자마자 대기 글을 꺼내 보냈다.
  serverQueue.items = [];
  view.rerender({ isLoading: false });

  // 5초 주기보다 훨씬 빨리 사라져야 한다.
  await waitFor(() => assert.equal(view.result.current.queuedDrafts.length, 0), { timeout: 1_000 });
});

test('서버가 아직 꺼내 가지 않았으면 카드를 남긴다', async () => {
  const view = renderComposer();
  view.rerender({ isLoading: false });

  await new Promise((resolve) => setTimeout(resolve, 1_700));
  assert.equal(view.result.current.queuedDrafts.length, 1);
});
