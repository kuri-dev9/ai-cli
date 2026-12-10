import path from 'node:path';

import { roomsDb, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import {
  buildSignalContent,
  checkSignalLoop,
  findOwnRoomParticipant,
  listSignalTargets,
  noteSignalSentTo,
  peekSignalHop,
  peekSignalSender,
  readSignalOptions,
  resolveSignalTarget,
  ROOM_REPLY_WINDOW_MS,
  SELF,
  shortSessionId,
  suggestSignalTargets,
  wakeSignalDispatcher,
} from '@/modules/scheduled-messages/services/session-signals.service.js';
import type { SignalOptions, SignalTarget } from '@/modules/scheduled-messages/services/session-signals.service.js';

/**
 * AI 가 일하는 도중에 다른 대화와 주고받는 통로(신호 API).
 *
 * 답에 `[신호 …]` 줄을 남기는 방식은 답이 끝나야 나가고, 답을 기다렸다 받을 수도
 * 없다. 그래서 실행마다 MCP 도구(ai_cli_signal)를 붙여 준다. 도구는 이 서버의
 * `/api/agent-signals` 를 부르고, 서버는 실행마다 나눠 준 토큰으로 누가 부르는지
 * 안다 — 토큰에 대화 id 가 들어 있고 서버 비밀값으로 서명되어 있다.
 *
 * 받은함은 따로 두지 않는다. 아직 대화에 들어가지 못한 신호(받는 대화가 일하는
 * 중이라 기다리는 예약 행)가 곧 받은함이다. 도구로 읽으면 그 행을 가져가므로,
 * 같은 신호가 나중에 새 차례로 또 들어가지 않는다.
 */

/** 신호를 받은 대화가 이 시간 안에 다시 보내면 이어진 것으로 센다. */
const HOP_WINDOW_MS = 30 * 60 * 1000;
/** 받은함을 기다리는 가장 긴 시간. */
const MAX_INBOX_WAIT_MS = 120_000;
const INBOX_POLL_MS = 1_000;
const MAX_MESSAGE_LENGTH = 50_000;

/**
 * 신호를 주고받는 쪽의 대화. 룸 참가자는 룸(방장 세션)으로 주고받는다 — 참가자
 * 세션은 신호를 직접 받지 않는다.
 */
export function signalHomeSession(sessionId: string): { sessionId: string; isRoom: boolean } {
  const participant = roomsDb.getParticipantBySession(sessionId);
  const room = participant ? roomsDb.getRoom(participant.room_id) : roomsDb.getRoomByHostSession(sessionId);
  return room ? { sessionId: room.host_session_id, isRoom: true } : { sessionId, isRoom: false };
}

function ownerUserId(): number {
  const user = userDb.getFirstUser();
  const id = Number(user?.id);
  if (!Number.isInteger(id)) {
    throw new Error('No user is registered on this server.');
  }
  return id;
}

function describeTarget(target: SignalTarget) {
  return {
    address: `#${target.shortId}`,
    title: target.title || '(untitled)',
    project: target.projectName,
    provider: target.provider,
    isRoom: target.isRoom,
  };
}

export const agentSignalsService = {
  whoami(sessionId: string) {
    const home = signalHomeSession(sessionId);
    const row = sessionsDb.getSessionById(home.sessionId);
    return {
      address: `#${shortSessionId(home.sessionId)}`,
      title: (row?.custom_name ?? '').trim() || '(untitled)',
      project: row?.project_path ? path.basename(row.project_path) : '',
      isRoom: home.isRoom,
    };
  },

  targets(sessionId: string, query: string) {
    const home = signalHomeSession(sessionId);
    const wanted = query.trim().toLowerCase().replace(/^[@#]/u, '');
    const fromProject = sessionsDb.getSessionById(home.sessionId)?.project_path ?? null;
    return listSignalTargets()
      .filter((target) => target.sessionId !== home.sessionId && target.title)
      .filter((target) => !wanted
        || target.title.toLowerCase().includes(wanted)
        || target.projectName.toLowerCase().includes(wanted)
        || target.shortId.includes(wanted))
      // 같은 프로젝트, 최근에 쓴 순.
      .sort((a, b) => Number(b.projectPath === fromProject) - Number(a.projectPath === fromProject)
        || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 30)
      .map(describeTarget);
  },

  /**
   * 지금 보낸다. 받는 대화가 쉬고 있으면 바로 깨우고, 일하는 중이면 그 일이 끝난 뒤
   * 들어간다 — 그 사이에 받는 쪽이 받은함을 읽으면 거기서 바로 받는다.
   */
  send(sessionId: string, to: string, message: string) {
    const text = message.trim();
    if (!text) {
      return { ok: false as const, reason: 'message is empty.' };
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      return { ok: false as const, reason: `message is longer than ${MAX_MESSAGE_LENGTH} characters.` };
    }
    const home = signalHomeSession(sessionId);
    const hop = peekSignalHop(home.sessionId, HOP_WINDOW_MS) + 1;
    // 룸이 자기 참가자를 부르는 것은 룸 안의 일이다. 룸에 "@이름" 글로 넣는다.
    const own = findOwnRoomParticipant(home.sessionId, to);
    if (own === SELF) {
      return { ok: false as const, reason: 'That is this room itself.' };
    }
    if (own) {
      const row = scheduledMessagesDb.create({
        userId: ownerUserId(),
        sessionId: home.sessionId,
        content: `@${own} ${text}`,
        options: { scheduledByReply: true, viaTool: true },
        scheduledFor: new Date(),
      });
      wakeSignalDispatcher();
      return { ok: true as const, id: row.id, to: { name: own, inThisRoom: true }, note: 'Posted to this room as a call to that participant.' };
    }
    const resolved = resolveSignalTarget(to, home.sessionId);
    if (!resolved.ok) {
      return {
        ok: false as const,
        reason: resolved.reason,
        candidates: suggestSignalTargets(to, home.sessionId).map(describeTarget),
      };
    }
    if (resolved.target.sessionId === home.sessionId) {
      return { ok: false as const, reason: 'That is this conversation itself.' };
    }
    // 이 대화에 일을 맡긴 쪽에 보내는 것이면 회신이다. 회신은 횟수로 막지 않고,
    // 끝날 때 자동 회신도 하지 않는다.
    const isReply = peekSignalSender(
      home.sessionId,
      // 일반 대화는 그 실행이 끝날 때까지 기록이 남는다. 룸은 여러 차례가 돌아 시간으로 끊는다.
      home.isRoom ? ROOM_REPLY_WINDOW_MS : Number.POSITIVE_INFINITY,
    ) === resolved.target.sessionId;
    const blocked = isReply ? null : checkSignalLoop(home.sessionId, hop);
    if (blocked) {
      return {
        ok: false as const,
        reason: `${blocked} (Stopped to avoid a signal loop. Ask the user before sending more.)`,
      };
    }
    noteSignalSentTo(home.sessionId, resolved.target.sessionId);
    const row = scheduledMessagesDb.create({
      userId: ownerUserId(),
      sessionId: resolved.target.sessionId,
      content: buildSignalContent(home.sessionId, text, false, resolved.target.sessionId),
      options: { signal: { fromSessionId: home.sessionId, hop, ...(isReply ? { isReply: true } : {}) } satisfies SignalOptions, viaTool: true },
      scheduledFor: new Date(),
    });
    wakeSignalDispatcher();
    return {
      ok: true as const,
      id: row.id,
      to: describeTarget(resolved.target),
      note: resolved.target.isRoom
        ? 'Posted to the room; the room host will take it. Rooms have no automatic reply; the room is asked to send its result back to you.'
        : 'Delivered now if that conversation is idle, otherwise right after its current work. When it finishes, its final answer comes back to you automatically: in your inbox (signal_inbox) while you are working, or as a new message once you are done.',
    };
  },

  /**
   * 아직 대화에 들어가지 않은 신호를 가져간다. 없으면 `waitSeconds` 동안 기다린다.
   * 룸은 신호가 바로 룸 메시지로 올라가므로 여기로 오지 않는다.
   */
  async inbox(sessionId: string, waitSeconds: number, signal?: AbortSignal) {
    const home = signalHomeSession(sessionId);
    const deadline = Date.now() + Math.min(Math.max(0, waitSeconds) * 1000, MAX_INBOX_WAIT_MS);
    for (;;) {
      const taken = scheduledMessagesDb.listPendingForSession(home.sessionId)
        .filter((row) => readSignalOptions(safeParse(row.options)))
        .filter((row) => scheduledMessagesDb.claimPending(row.id))
        .map((row) => {
          const from = readSignalOptions(safeParse(row.options))!.fromSessionId;
          return {
            from: `#${shortSessionId(from)}`,
            fromTitle: (sessionsDb.getSessionById(from)?.custom_name ?? '').trim() || '(untitled)',
            at: row.created_at,
            message: row.content,
          };
        });
      if (taken.length > 0 || Date.now() >= deadline || signal?.aborted) {
        return { messages: taken, ...(home.isRoom ? { note: 'Signals to a room arrive as room messages, not here.' } : {}) };
      }
      await new Promise((resolve) => setTimeout(resolve, INBOX_POLL_MS));
    }
  },
};

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
