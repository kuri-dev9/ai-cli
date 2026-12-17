import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';

import { api, readApiJson } from '@/shared/api';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import type { RoomDetail, RoomMessage, RoomPermissionMode, RoomRuntimeState } from '@/shared/types';
import {
  INITIAL_ROOM_VIEW_STATE,
  roomViewReducer,
} from '@/modules/rooms/utils/roomTimelineReducer';
import { useRoomRealtime } from '@/modules/rooms/hooks/useRoomRealtime';

type PermissionDecision = { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown };

/**
 * Loads the room hosted by `hostSessionId` and keeps it live: persisted
 * timeline, runtime state, the running participant's stream and its
 * permission prompts, plus the actions the room view can take.
 */
export function useRoom(hostSessionId: string) {
  const { sendMessage } = useWebSocket();
  const [viewState, dispatch] = useReducer(roomViewReducer, INITIAL_ROOM_VIEW_STATE);
  // Shown in place of the room when the first load fails; later refetch
  // failures keep the last good snapshot on screen instead.
  const [loadError, setLoadError] = useState<string | null>(null);
  const roomId = viewState.detail?.room.roomId ?? null;
  // Lets the stable action callbacks below read the room without re-creating them.
  const roomIdRef = useRef(roomId);
  const viewStateRef = useRef(viewState);
  useLayoutEffect(() => {
    roomIdRef.current = roomId;
    viewStateRef.current = viewState;
  });

  const reload = useCallback(async () => {
    try {
      const knownRoomId = roomIdRef.current;
      const response = knownRoomId ? await api.rooms.get(knownRoomId) : await api.rooms.bySession(hostSessionId);
      const body = await readApiJson<{ data?: RoomDetail | null }>(response);
      if (body.data) {
        dispatch({ type: 'detail_loaded', detail: body.data });
        setLoadError(null);
      } else if (!knownRoomId) {
        setLoadError('not_a_room');
      }
    } catch (error) {
      if (!roomIdRef.current) {
        setLoadError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [hostSessionId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const reloadInBackground = useCallback(() => {
    void reload();
  }, [reload]);

  useRoomRealtime({
    roomId,
    lives: viewState.lives,
    isRunning: viewState.detail?.state?.status === 'running',
    dispatch,
    reload: reloadInBackground,
  });

  /**
   * Posts a user message. The server queues it for the next turn when a
   * participant is running; a host command runs as written in the host session.
   */
  const postMessage = useCallback(async (message: { content: string; attachments?: unknown[]; hostCommand?: boolean }) => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.postMessage(roomIdRef.current, message);
    const body = await readApiJson<{ data?: { message?: RoomMessage; state?: RoomRuntimeState } }>(response);
    if (body.data?.message) {
      dispatch({ type: 'room_message', message: body.data.message });
    }
    if (body.data?.state) {
      dispatch({ type: 'room_state', state: body.data.state });
    }
  }, []);

  const stop = useCallback(async () => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.stop(roomIdRef.current);
    const body = await readApiJson<{ data?: { state?: RoomRuntimeState } }>(response);
    if (body.data?.state) {
      dispatch({ type: 'room_state', state: body.data.state });
    }
  }, []);

  /** Cuts the running participant off so the waiting user message is handled now. */
  /** 참가자 세션의 맥락을 줄인다. id 를 주지 않으면 세션이 있는 전원이 줄인다. */
  const compact = useCallback(async (participantId?: string) => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.compact(roomIdRef.current, participantId);
    const body = await readApiJson<{ data?: { state?: RoomRuntimeState } }>(response);
    if (body.data?.state) {
      dispatch({ type: 'room_state', state: body.data.state });
    }
  }, []);

  const interrupt = useCallback(async () => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.interrupt(roomIdRef.current);
    const body = await readApiJson<{ data?: { state?: RoomRuntimeState } }>(response);
    if (body.data?.state) {
      dispatch({ type: 'room_state', state: body.data.state });
    }
  }, []);

  /** Takes back a waiting message: it leaves the timeline and no participant reads it. */
  const cancelPendingMessage = useCallback(async (messageId: number) => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.cancelPendingMessage(roomIdRef.current, messageId);
    const body = await readApiJson<{ data?: { state?: RoomRuntimeState } }>(response);
    dispatch({ type: 'room_message_deleted', messageId });
    if (body.data?.state) {
      dispatch({ type: 'room_state', state: body.data.state });
    }
  }, []);

  const updateParticipant = useCallback(async (
    participantId: string,
    changes: {
      permissionMode?: RoomPermissionMode;
      displayName?: string;
      roleName?: string;
      rolePrompt?: string;
      persona?: string;
      model?: string;
      effort?: string;
      claudeAccountId?: string;
    },
  ) => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.updateParticipant(roomIdRef.current, participantId, changes);
    const body = await readApiJson<{ data?: RoomDetail }>(response);
    if (body.data) {
      dispatch({ type: 'detail_loaded', detail: body.data });
    }
  }, []);

  /** Returns the updated room so the caller can refresh the sidebar index too. */
  const removeParticipant = useCallback(async (participantId: string): Promise<RoomDetail | null> => {
    if (!roomIdRef.current) return null;
    const response = await api.rooms.removeParticipant(roomIdRef.current, participantId);
    const body = await readApiJson<{ data?: RoomDetail }>(response);
    if (body.data) {
      dispatch({ type: 'detail_loaded', detail: body.data });
    }
    return body.data ?? null;
  }, []);

  /** 방장을 이 참가자에게 넘긴다. */
  const setLeader = useCallback(async (participantId: string) => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.setLeader(roomIdRef.current, participantId);
    const body = await readApiJson<{ data?: RoomDetail }>(response);
    if (body.data) {
      dispatch({ type: 'detail_loaded', detail: body.data });
    }
  }, []);

  const updateSettings = useCallback(async (changes: {
    maxAutoTurns?: number;
    splitWork?: boolean;
    discussion?: boolean;
    hostLed?: boolean;
    autoCompact?: boolean;
    autoCompactEveryTurns?: number;
    autoCompactTokens?: number;
    notifyTelegram?: boolean;
    /** 룸 전체 권한. 참가자별로 따로 둔 값은 서버가 함께 지운다. */
    permissionMode?: RoomPermissionMode;
  }) => {
    if (!roomIdRef.current) return;
    const response = await api.rooms.update(roomIdRef.current, changes);
    const body = await readApiJson<{ data?: RoomDetail }>(response);
    if (body.data) {
      dispatch({ type: 'detail_loaded', detail: body.data });
    }
  }, []);

  /** Pulls in the timeline entries before the oldest one on screen. */
  const loadOlderMessages = useCallback(async () => {
    const currentRoomId = roomIdRef.current;
    const oldest = viewStateRef.current.detail?.messages[0];
    if (!currentRoomId || !oldest) return;
    const response = await api.rooms.olderMessages(currentRoomId, oldest.id);
    const body = await readApiJson<{ data?: { messages?: RoomMessage[]; hasOlderMessages?: boolean } }>(response);
    dispatch({
      type: 'older_messages_loaded',
      roomId: currentRoomId,
      messages: Array.isArray(body.data?.messages) ? body.data.messages : [],
      hasOlderMessages: Boolean(body.data?.hasOlderMessages),
    });
  }, []);

  /** Applies a detail returned by another call (e.g. adding a participant). */
  const applyDetail = useCallback((detail: RoomDetail) => {
    dispatch({ type: 'detail_loaded', detail });
  }, []);

  // Same frame the chat composer sends; the server routes it by requestId.
  const answerPermission = useCallback((requestIds: string | string[], decision: PermissionDecision) => {
    const ids = (Array.isArray(requestIds) ? requestIds : [requestIds]).filter(Boolean);
    if (ids.length === 0) return;
    // 연결이 끊겨 보내지 못한 답은 창을 닫지 않고 남겨 둔다.
    const sentIds = ids.filter((requestId) => (
      sendMessage({
        type: 'chat.permission-response',
        requestId,
        allow: Boolean(decision.allow),
        updatedInput: decision.updatedInput,
        message: decision.message,
        rememberEntry: decision.rememberEntry,
      })
    ));
    dispatch({ type: 'permissions_answered', requestIds: sentIds });
  }, [sendMessage]);

  return {
    detail: viewState.detail,
    lives: viewState.lives,
    pendingPermissions: viewState.pendingPermissions,
    loadError,
    postMessage,
    interrupt,
    cancelPendingMessage,
    stop,
    updateSettings,
    compact,
    updateParticipant,
    removeParticipant,
    setLeader,
    applyDetail,
    answerPermission,
    loadOlderMessages,
  };
}
