import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { useQuoteActions } from '@/modules/chat/hooks/useQuoteActions';
import { readDraftText, resetChatDrafts, writeDraftText } from '@/shared/chatDrafts';
import type { PermissionMode, Project } from '@/shared/types';

/**
 * 새 세션으로 가져가는 인용은 그 프로젝트의 "아직 보내지 않은 대화" 초안에
 * 먼저 써 둔다. 보낸 메시지를 고치던 중이면 편집을 끝내고, 고치던 글이 떠나는
 * 세션의 초안으로 남지 않아야 한다.
 */

const PROJECT: Project = {
  projectId: 'project-1',
  displayName: 'Project One',
  fullPath: '/tmp/project-one',
};
const SESSION_ID = 'session-a';
const NEW_CHAT_SCOPE = `project:${PROJECT.projectId}`;

// 입력창이 네트워크에 닿는 길은 이것뿐이다. 막아 두어 초안 동작만 본다.
vi.mock('@/shared/api', () => {
  const okJson = (data: unknown) => Promise.resolve({ ok: true, json: async () => data });
  return {
    api: {
      user: {
        drafts: () => okJson({ success: true, drafts: [] }),
        saveDraft: () => okJson({ success: true }),
        deleteDraft: () => okJson({ success: true }),
        preferences: () => okJson({ success: true, preferences: {} }),
        savePreferences: () => okJson({ success: true, preferences: {} }),
      },
      commands: { list: () => okJson({ success: true, commands: [] }) },
      files: { search: () => okJson({ success: true, files: [] }) },
    },
  };
});

const renderQuoteComposer = (onStartNewSession: (project: Project) => void) => renderHook(() => {
  const composer = useChatComposerState({
    selectedProject: PROJECT,
    selectedSession: { id: SESSION_ID },
    currentSessionId: SESSION_ID,
    provider: 'claude',
    permissionMode: 'default',
    cyclePermissionMode: () => undefined,
    resolvePermissionModeForProvider: () => 'default' as PermissionMode,
    currentProviderModel: 'test-model',
    currentProviderEffort: 'medium',
    isLoading: false,
    canAbortSession: false,
    tokenBudget: null,
    sendMessage: () => true,
    scrollToBottom: () => undefined,
    addMessage: () => undefined,
    setIsUserScrolledUp: () => undefined,
    setPendingPermissionRequests: () => undefined,
  });
  const quote = useQuoteActions({
    setInput: composer.setInput,
    textareaRef: composer.textareaRef,
    newSession: {
      project: PROJECT,
      onStartNewSession,
      sourceSessionId: SESSION_ID,
      sourceTitle: '설계 회의',
      isEditingSentMessage: Boolean(composer.editingAnchorId),
      cancelEditMessage: composer.cancelEditMessage,
    },
  });
  return { composer, quote };
});

beforeEach(() => {
  localStorage.clear();
  resetChatDrafts();
});

describe('새 세션에 인용', () => {
  it('프로젝트 새 대화 초안에 출처 링크와 함께 인용을 덧붙이고 새 세션을 연다', async () => {
    writeDraftText(NEW_CHAT_SCOPE, '쓰던 메모');
    const onStartNewSession = vi.fn();
    const view = renderQuoteComposer(onStartNewSession);

    await act(async () => {
      view.result.current.quote.handleQuoteInNewSession?.('케이블이 짧다');
    });

    expect(readDraftText(NEW_CHAT_SCOPE)).toBe(
      '쓰던 메모\n\n> 케이블이 짧다\n>\n> — [설계 회의](/session/session-a)\n\n',
    );
    expect(onStartNewSession).toHaveBeenCalledWith(PROJECT);
  });

  it('보낸 메시지를 고치던 중이면 편집을 끝내고 그 글을 떠나는 세션 초안에 남기지 않는다', async () => {
    const view = renderQuoteComposer(vi.fn());

    await act(async () => {
      view.result.current.composer.beginEditMessage({
        type: 'user',
        content: '고치던 질문',
        transcriptAnchorId: 'anchor-1',
        timestamp: '2026-12-01T00:00:00.000Z',
      });
    });
    expect(view.result.current.composer.editingAnchorId).toBe('anchor-1');
    expect(readDraftText(SESSION_ID)).toBe('고치던 질문');

    await act(async () => {
      view.result.current.quote.handleQuoteInNewSession?.('인용할 글');
    });

    expect(view.result.current.composer.editingAnchorId).toBeNull();
    expect(readDraftText(SESSION_ID)).toBe('');
    expect(readDraftText(NEW_CHAT_SCOPE)).toContain('> 인용할 글');
  });

  it('이 세션 입력창 인용은 쓰던 글 아래에 붙는다', async () => {
    const view = renderQuoteComposer(vi.fn());

    await act(async () => {
      view.result.current.composer.setInput('질문 하나');
    });
    await act(async () => {
      view.result.current.quote.handleQuoteInReply('답의 한 줄');
    });

    expect(view.result.current.composer.input).toBe('질문 하나\n\n> 답의 한 줄\n\n');
  });
});
