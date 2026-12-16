import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, Dispatch, KeyboardEvent, RefObject, SetStateAction } from 'react';

import { api } from '@/shared/api';
import type { SignalTarget } from '@/shared/types';
import {
  buildSessionMentionToken,
  filterSessionMentionTargets,
  findSessionMentionQuery,
  insertSessionMentionToken,
  readDraggedSession,
  SESSION_DRAG_MIME,
} from '@/modules/chat/utils/sessionMentions';
import type { SessionMentionQuery } from '@/modules/chat/utils/sessionMentions';

/** 대화 목록을 다시 받아 오기 전에 쓰는 시간. 고르기를 열 때마다 서버를 부르지 않는다. */
const TARGETS_FRESH_MS = 30_000;

type UseSessionMentionsOptions = {
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  textareaRef: RefObject<HTMLTextAreaElement>;
  /** 지금 대화. 목록에서 뺀다. */
  currentSessionId?: string | null;
  /** 토큰을 넣고 커서를 옮겼을 때 부른다. 같은 입력창의 파일 고르기도 새 커서 자리를 알아야 한다. */
  onCaretChange?: (caret: number) => void;
};

/** 입력창이 그리는 데 필요한 것. ChatComposer 가 받는다. */
export type SessionMentionController = {
  isOpen: boolean;
  candidates: SignalTarget[];
  selectedIndex: number;
  loading: boolean;
  query: string;
  select: (target: SignalTarget) => void;
  setSelectedIndex: (index: number) => void;
  handleDragOver: (event: DragEvent<HTMLElement>) => boolean;
  handleDrop: (event: DragEvent<HTMLTextAreaElement>) => boolean;
};

/**
 * 입력창에서 `#` 로 다른 대화를 고르고, 사이드바에서 끌어온 대화를 받는다.
 *
 * 넣는 글은 `@프로젝트 · 제목(#번호)` 이라 사람이 다른 대화에 가서 주소를 가져올 필요가 없다.
 */
export function useSessionMentions({ input, setInput, textareaRef, currentSessionId, onCaretChange }: UseSessionMentionsOptions) {
  const [cursorPosition, setCursorPosition] = useState(0);
  // 받아 온 대화 목록. `loaded` 가 false 면 아직 한 번도 받지 못했다.
  const [targetsState, setTargetsState] = useState<{ items: SignalTarget[]; loaded: boolean }>({ items: [], loaded: false });
  const targets = targetsState.items;
  // 고른 항목. 쓰는 글이 바뀌면(다른 key) 맨 위로 돌아간다.
  const [selection, setSelection] = useState<{ key: string; index: number }>({ key: '', index: 0 });
  // 사용자가 Esc 로 닫은 고르기. 글을 더 쓰면 다시 열린다.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const fetchedAtRef = useRef(0);
  const fetchingRef = useRef(false);

  const mention: SessionMentionQuery | null = useMemo(
    () => findSessionMentionQuery(input, cursorPosition),
    [input, cursorPosition],
  );
  const mentionKey = mention ? `${mention.start}:${mention.query}` : '';
  const activeMention = mention && mentionKey !== dismissedKey ? mention : null;

  // 고르기가 열릴 때 대화 목록을 받아 온다. 오래됐으면 다시 받는다. 한 번에 하나만 받고,
  // 글을 더 쓰는 사이에 온 결과도 버리지 않는다(목록은 같다).
  const wantsTargets = Boolean(activeMention);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!wantsTargets || fetchingRef.current) return;
    if (Date.now() - fetchedAtRef.current < TARGETS_FRESH_MS) return;
    fetchingRef.current = true;
    void (async () => {
      let items: SignalTarget[] | null = null;
      try {
        const response = await api.scheduledMessages.targets();
        const payload = await response.json();
        items = Array.isArray(payload?.data) ? payload.data : [];
        fetchedAtRef.current = Date.now();
      } catch (error) {
        console.error('Failed to load conversations for # mention:', error);
      } finally {
        fetchingRef.current = false;
        // 못 받았으면 전에 받은 목록을 그대로 둔다.
        if (mountedRef.current) setTargetsState((previous) => ({ items: items ?? previous.items, loaded: true }));
      }
    })();
  }, [wantsTargets]);
  const loading = wantsTargets && !targetsState.loaded;

  const candidates = useMemo(
    () => (activeMention ? filterSessionMentionTargets(targets, activeMention.query, currentSessionId) : []),
    [activeMention, targets, currentSessionId],
  );
  const isOpen = Boolean(activeMention) && (candidates.length > 0 || loading);
  const selectedIndex = selection.key === mentionKey ? Math.min(selection.index, Math.max(0, candidates.length - 1)) : 0;
  const setSelectedIndex = useCallback((index: number) => {
    setSelection({ key: mentionKey, index });
  }, [mentionKey]);

  const placeCaret = useCallback((caret: number) => {
    setCursorPosition(caret);
    onCaretChange?.(caret);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  }, [textareaRef, onCaretChange]);

  const select = useCallback((target: SignalTarget) => {
    if (!activeMention) return;
    const end = activeMention.start + 1 + activeMention.query.length;
    const next = insertSessionMentionToken(input, activeMention.start, end, buildSessionMentionToken(target));
    setInput(next.text);
    placeCaret(next.caret);
  }, [activeMention, input, setInput, placeCaret]);

  /** 고르기가 열려 있으면 키를 먼저 받는다. 받았으면 true. */
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!isOpen || event.nativeEvent.isComposing) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (candidates.length === 0) return false;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSelectedIndex((selectedIndex + step + candidates.length) % candidates.length);
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      if (candidates.length === 0) return false;
      event.preventDefault();
      select(candidates[selectedIndex] ?? candidates[0]);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissedKey(mentionKey);
      return true;
    }
    return false;
  }, [isOpen, candidates, selectedIndex, setSelectedIndex, select, mentionKey]);

  /** 끌어온 것이 대화면 놓을 수 있게 한다. 처리했으면 true. */
  const handleDragOver = useCallback((event: DragEvent<HTMLElement>): boolean => {
    if (!Array.from(event.dataTransfer?.types ?? []).includes(SESSION_DRAG_MIME)) return false;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    return true;
  }, []);

  /** 사이드바에서 끌어온 대화를 커서 자리(없으면 끝)에 넣는다. 처리했으면 true. */
  const handleDrop = useCallback((event: DragEvent<HTMLTextAreaElement>): boolean => {
    const session = readDraggedSession(event.dataTransfer);
    if (!session) return false;
    event.preventDefault();
    event.stopPropagation();
    const textarea = event.currentTarget;
    const focused = typeof document !== 'undefined' && document.activeElement === textarea;
    const start = focused ? textarea.selectionStart ?? input.length : input.length;
    const end = focused ? textarea.selectionEnd ?? start : start;
    const next = insertSessionMentionToken(input, start, end, buildSessionMentionToken(session));
    setInput(next.text);
    placeCaret(next.caret);
    return true;
  }, [input, setInput, placeCaret]);

  const controller: SessionMentionController = useMemo(() => ({
    isOpen,
    candidates,
    selectedIndex,
    loading,
    query: activeMention?.query ?? '',
    select,
    setSelectedIndex,
    handleDragOver,
    handleDrop,
  }), [isOpen, candidates, selectedIndex, setSelectedIndex, loading, activeMention?.query, select, handleDragOver, handleDrop]);

  return {
    sessionMention: controller,
    setSessionMentionCursor: setCursorPosition,
    handleSessionMentionKeyDown: handleKeyDown,
  };
}
