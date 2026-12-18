import { useCallback } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';

import { readDraftText, writeDraftText } from '@/shared/chatDrafts';
import type { Project } from '@/shared/types';
import { appendQuoteToDraft, buildQuoteBlock } from '@/modules/chat/utils/quoteReply';

/** 인용이 입력창에 들어오기를 기다리는 최대 프레임 수. 넘으면 포기한다. */
const QUOTE_FOCUS_MAX_FRAMES = 30;

/** 새 세션으로 인용을 가져갈 때 필요한 것들. 없으면 그 동작을 내놓지 않는다. */
type QuoteNewSessionOptions = {
  /** 새 세션을 열 프로젝트. 아직 보내지 않은 대화는 이 프로젝트 스코프에 초안을 둔다. */
  project: Project;
  /** 사이드바의 새 세션과 같이 빈 새 세션을 연다. */
  onStartNewSession: (project: Project) => void;
  /** 인용을 가져온 세션. 있으면 출처 줄에 링크로 남는다. */
  sourceSessionId: string | null;
  /** 출처 세션 제목. 없을 때 쓸 일반 이름은 부르는 쪽이 정한다. */
  sourceTitle: string;
  /** 보낸 메시지를 고치는 중인지. 그렇다면 떠나기 전에 편집을 끝낸다. */
  isEditingSentMessage: boolean;
  cancelEditMessage: () => void;
};

type UseQuoteActionsOptions = {
  setInput: Dispatch<SetStateAction<string>>;
  textareaRef: RefObject<HTMLTextAreaElement>;
  newSession?: QuoteNewSessionOptions | null;
};

/**
 * Used by chat's ChatInterface and (through the chat barrel) the rooms module's
 * RoomInterface: 답변에서 고른 글을 입력창에 인용하거나, 새 세션의 입력창에
 * 인용해 넣는 동작을 만든다. 새 세션 동작은 `newSession` 이 있을 때만 준다.
 */
export function useQuoteActions({ setInput, textareaRef, newSession }: UseQuoteActionsOptions) {
  // 방금 넘긴 인용 아래에 커서를 둔다. 새 세션으로 가져간 인용은 그 세션의
  // 초안과 함께 몇 번의 렌더 뒤에야 입력창에 들어오므로 그때까지 기다리고,
  // 끝내 들어오지 않으면 엉뚱한 입력창을 잡지 않도록 포기한다.
  const focusComposerAfterQuote = useCallback((quoteBlock: string) => {
    // 누른 탭을 처리하는 동안에도 한 번 잡아 둔다. 휴대폰은 이때 잡은
    // 포커스에서만 키보드를 올린다.
    textareaRef.current?.focus({ preventScroll: true });
    let framesLeft = QUOTE_FOCUS_MAX_FRAMES;
    const focusWhenQuoted = () => {
      const textarea = textareaRef.current;
      if (textarea && textarea.value.includes(quoteBlock)) {
        textarea.focus();
        const caretPosition = textarea.value.length;
        textarea.setSelectionRange(caretPosition, caretPosition);
        textarea.scrollTop = textarea.scrollHeight;
        return;
      }
      framesLeft -= 1;
      if (framesLeft > 0) {
        window.requestAnimationFrame(focusWhenQuoted);
      }
    };
    window.requestAnimationFrame(focusWhenQuoted);
  }, [textareaRef]);

  /** 고른 글을 지금 입력창에 인용해 바로 답할 수 있게 한다. */
  const handleQuoteInReply = useCallback((selectedText: string) => {
    const quoteBlock = buildQuoteBlock(selectedText);
    setInput((previous) => appendQuoteToDraft(previous, quoteBlock));
    focusComposerAfterQuote(quoteBlock);
  }, [focusComposerAfterQuote, setInput]);

  const project = newSession?.project;
  const onStartNewSession = newSession?.onStartNewSession;
  const sourceSessionId = newSession?.sourceSessionId ?? null;
  const sourceTitle = newSession?.sourceTitle ?? '';
  const isEditingSentMessage = newSession?.isEditingSentMessage ?? false;
  const cancelEditMessage = newSession?.cancelEditMessage;

  /**
   * 이 프로젝트에 새 세션을 열고 고른 글을 그 입력창에 인용해 둔다. 인용은
   * 새 대화의 초안에 먼저 써 두어 도착했을 때 입력창에 보이게 하고, 이
   * 세션을 출처로 적어 새 세션에서 돌아올 수 있게 한다.
   */
  const handleQuoteInNewSession = useCallback((selectedText: string) => {
    if (!project || !onStartNewSession) return;
    const quoteBlock = buildQuoteBlock(
      selectedText,
      sourceSessionId ? { sessionId: sourceSessionId, title: sourceTitle } : undefined,
    );
    // 보낸 메시지 편집은 떠나는 세션의 것이다. 남겨 두면 새 세션의 첫 전송이
    // 그 세션에 없는 메시지의 편집이 되어 서버가 거절한다.
    if (isEditingSentMessage) {
      cancelEditMessage?.();
    }
    // 아직 보내지 않은 대화의 초안은 프로젝트 스코프에 둔다(chatDrafts 참고).
    const newChatDraftScope = `project:${project.projectId}`;
    writeDraftText(newChatDraftScope, appendQuoteToDraft(readDraftText(newChatDraftScope), quoteBlock));
    onStartNewSession(project);
    focusComposerAfterQuote(quoteBlock);
  }, [
    cancelEditMessage,
    focusComposerAfterQuote,
    isEditingSentMessage,
    onStartNewSession,
    project,
    sourceSessionId,
    sourceTitle,
  ]);

  return {
    handleQuoteInReply,
    handleQuoteInNewSession: project && onStartNewSession ? handleQuoteInNewSession : undefined,
  };
}
