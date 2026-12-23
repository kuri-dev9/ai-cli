import { useCallback, useEffect, useState } from 'react';

import type { ChatMessage } from '@/shared/types';

type PendingCut = { content: string; anchorId?: string };

/**
 * 다른 대화로 옮겨서 이 대화에서는 빼기로 한 글. 대화별로 하나다.
 * 옮긴 뒤 바로 받는 대화로 넘어갔다 돌아와도 남아 있도록 컴포넌트 밖에 둔다.
 */
const pendingCuts = new Map<string, PendingCut>();

/** 마지막에 보낸 글. 그 뒤로 보낸 것이 없어야 빼도 다른 대화가 함께 지워지지 않는다. */
function findLastUserMessage(messages: ChatMessage[]): ChatMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].type === 'user') return messages[index];
  }
  return undefined;
}

/** 창을 연 사이 기록을 다시 읽어 객체가 바뀔 수 있으므로, 번호나 내용으로 같은 글인지 본다. */
export function isLastUserMessage(messages: ChatMessage[], message: ChatMessage): boolean {
  const last = findLastUserMessage(messages);
  if (!last) return false;
  if (last.transcriptAnchorId && message.transcriptAnchorId) return last.transcriptAnchorId === message.transcriptAnchorId;
  return (last.content ?? '').trim() === (message.content ?? '').trim();
}

type UseMovedMessageCutOptions = {
  sessionId: string | null;
  chatMessages: ChatMessage[];
  isProcessing: boolean;
  editingAnchorId: string | null;
  armCut: (anchorId: string) => void;
};

/**
 * Used by ChatInterface: 옮긴 글을 원래 대화에서 빼는 일을 맡는다. 프로바이더는 다음 글을 보낼
 * 때만 기록을 되돌릴 수 있어, 그때까지 입력창에 "여기부터 지움" 을 걸어 둔다. 방금 보낸 글은
 * 아직 기록 번호가 없으므로, 실행이 멈추고 번호가 생기면 건다.
 */
export function useMovedMessageCut({ sessionId, chatMessages, isProcessing, editingAnchorId, armCut }: UseMovedMessageCutOptions) {
  // 뺄 글을 새로 적으면 올려, 아래 effect 가 바로 다시 보게 한다.
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const pending = sessionId ? pendingCuts.get(sessionId) : undefined;
    if (!pending || isProcessing || editingAnchorId) return;
    // 그 뒤에 다른 글을 이미 보냈으면 걸지 않는다. 멀쩡한 대화까지 지우게 된다.
    const last = findLastUserMessage(chatMessages);
    if (!last?.transcriptAnchorId) return;
    const matches = pending.anchorId
      ? last.transcriptAnchorId === pending.anchorId
      : (last.content ?? '').trim() === pending.content;
    if (!matches) return;
    pending.anchorId = last.transcriptAnchorId;
    armCut(last.transcriptAnchorId);
  }, [armCut, chatMessages, editingAnchorId, isProcessing, revision, sessionId]);

  const cutMovedMessage = useCallback((message: ChatMessage) => {
    if (!sessionId) return;
    pendingCuts.set(sessionId, { content: (message.content ?? '').trim(), anchorId: message.transcriptAnchorId });
    setRevision((current) => current + 1);
  }, [sessionId]);

  const forgetMovedMessage = useCallback(() => {
    if (sessionId) pendingCuts.delete(sessionId);
  }, [sessionId]);

  return { cutMovedMessage, forgetMovedMessage };
}
