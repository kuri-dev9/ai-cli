import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { getDatabasePath, roomsDb, scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import type { RoomRow } from '@/modules/database/index.js';
import { onBackgroundWorkCompleted } from '@/modules/notifications/index.js';
import { peekSignalHop, peekSignalSender, ROOM_REPLY_WINDOW_MS, sendSignalsFromReply } from '@/modules/scheduled-messages/index.js';
import { providerTokenUsageService, sessionsService } from '@/modules/providers/index.js';
import { isSessionHandedToTelegram, notifyTelegramRoundFinished } from '@/modules/telegram-bridge/index.js';
import {
  activeRunJournal,
  chatRunRegistry,
  resolveTelegramRunPermissions,
  runDetachedChatTurn,
  TELEGRAM_READ_ONLY_TOOLS,
} from '@/modules/websocket/index.js';
import type { ProviderRuntimeGateway } from '@/modules/websocket/index.js';
import { broadcastRoomFrame } from '@/modules/rooms/services/room-broadcast.service.js';
import {
  buildTurnPrompt,
  MAX_MESSAGE_CHARS,
  nextParticipantAfter,
  parseAssignments,
  parseHandoff,
  parseScheduleCancels,
  parseSchedules,
  parseStopRequests,
  pickSpeakersForUserMessage,
  shortScheduleId,
  trimFirstTurnDelta,
} from '@/modules/rooms/services/room-prompt.service.js';
import type { RoomHandoff, RoomTurnMode } from '@/modules/rooms/services/room-prompt.service.js';
import {
  listActiveParticipants,
  listRoster,
  listStandbyMembers,
  returnSummonedToStandby,
  summonParticipant,
} from '@/modules/rooms/services/room-roster.service.js';
import {
  parseRoomPermissionMode,
  serializeHandoff,
  toRoomMessage,
  toRoomParticipant,
} from '@/modules/rooms/services/room-records.service.js';
import type {
  AnyRecord,
  LLMProvider,
  NormalizedMessage,
  RoomAttachment,
  RoomMessage,
  RoomParticipant,
  RoomPhase,
  RoomRuntimeState,
  RoomTask,
  RoomTurnKind,
} from '@/shared/types.js';
import {
  autoCompactNeedsUsage,
  COMPACT_COMMAND,
  COMPACTABLE_PROVIDERS,
  decideAutoCompact,
} from '@/shared/auto-compact.js';
import { parseSignalLines, shortSessionId } from '@/shared/schedule-time.js';
import { AppError } from '@/shared/utils.js';

/**
 * 룸의 차례를 돌린다.
 *
 * 보통은 한 번에 한 참가자가 답하고, 마지막 줄의 넘김 표시대로 다음 참가자가
 * 이어받는다. 룸 설정에 따라 두 가지가 더해진다.
 *
 * - 분담(split_work): 답에 `[작업 @이름] 할 일` 줄이 있으면 맡은 참가자들이
 *   동시에 일하고, 모두 끝나면 맡긴 참가자가 결과를 모아 정리한다. 같은 폴더를
 *   쓰므로 동시에 일하는 동안 파일을 고칠 수 있는 건 `수정` 을 맡은 한 명뿐이고,
 *   나머지는 읽기 전용으로 돈다.
 * - 의견(discussion): 한 참가자의 답이 올라올 때마다 나머지가 동시에 짧게
 *   의견을 낸다. 보탤 말이 없으면 `[PASS]` 로 넘어가고, 그 답은 남기지 않는다.
 * - 방장 주도(host_led): 방장이 `@이름` 으로 부른 참가자만 답하고, 그 답은
 *   방장에게 돌아간다. 의견 차례와 순서대로 돌리기는 하지 않는다.
 * - 자동 압축(auto_compact): 참가자 세션의 맥락 창이 많이 찼으면 그 차례 전에
 *   `/compact` 로 줄인다.
 *
 * 사용자는 언제든 글을 보낼 수 있고, 그 글은 바로 타임라인에 올라간 뒤 지금
 * 일하는 참가자들이 끝나는 대로 반영된다. [지금 끼어들기]는 그들을 끊는다.
 *
 * 상태는 메모리에 있고, 라운드가 도는 동안은 그 요약(턴 수, 일하던 참가자)을
 * `rooms.loop_state` 에도 적어 둔다. 서버가 내려갔다 뜨면 그것으로 이어 간다 —
 * 끊긴 참가자가 하던 일을 마무리하고, 방장이 이어서 진행한다(`resumeAfterRestart`).
 */

type RoomLoopState = {
  running: boolean;
  /** 정지 버튼. 새 사용자 메시지가 오면 풀린다. */
  halted: boolean;
  /** 지금 일하는 참가자 → 그 세션. 분담 중이면 여럿이다. */
  active: Map<string, string>;
  phase: RoomPhase;
  turnCount: number;
  /** 차례가 도는 중에 사용자가 보낸 글이 있다. 다음 차례 경계에서 처리한다. */
  pendingUserMessage: boolean;
  /**
   * 기다리는 사용자 글의 번호. 글은 이미 타임라인에 있어서, 취소하려면 어느 글인지
   * 알아야 지울 수 있다. 라운드가 글을 받거나 정지하면 비운다.
   */
  pendingMessageIds: number[];
  /** 메인 루프가 지금 돌리는 참가자. 그 차례 뒤의 글은 메인 루프가 직접 받는다. */
  mainSpeakerId: string | null;
  /**
   * 사용자가 끼어들어 끊은 세션. 그 답은 실패가 아니라 중단으로 남기고, 루프는
   * 멈추지 않은 채 기다리던 글로 넘어간다.
   */
  interruptedSessions: Set<string>;
  /**
   * 일하는 세션마다, 그 차례를 기다리는 루프를 풀어 주는 손잡이. 끼어들기는
   * 프로바이더 실행이 끝나기를 기다리지 않고 이것으로 루프를 놓아 준다 — 실행이
   * 끊기지 않고 매달리면 루프가 그 세션 하나에 무한정 묶이던 것을 막는다.
   */
  releaseWaiters: Map<string, () => void>;
  /**
   * 라운드가 도는 중에 사용자가 쉬고 있는 참가자에게 보낸 글을 그 자리에서 받는
   * 차례들. 라운드는 이것들이 끝날 때까지 닫히지 않는다.
   */
  sideTurns: Set<Promise<void>>;
  /** 마지막으로 글을 보낸 사용자. 참가자 턴을 그 사용자 이름으로 돌린다. */
  userId: string | number | null;
  /** `active` 중 읽기 전용으로 일하는 참가자. 끊겼다 이어 갈 때 같은 권한으로 돌린다. */
  readOnlyActive: Set<string>;
  /** 사용자 글로 시작한 라운드가 도는 중인지. 이때만 상태를 DB 에 적는다. */
  inRound: boolean;
  /** 이 라운드를 서버 재시작 뒤에 몇 번 이어 갔는지. */
  resumeCount: number;
  /** 서버가 다시 뜬 뒤 이어 갈 라운드. `runLoop` 가 처음에 한 번 꺼내 쓴다. */
  resume: { active: PersistedActive[] } | null;
  /**
   * 차례와 따로 대화를 줄이는 참가자 → 그 압축이 끝나는 약속. 라운드가 도는 중에
   * 쉬는 참가자만 먼저 줄일 때 생긴다. 그 참가자의 차례는 압축이 끝난 뒤에 시작한다.
   */
  compacting: Map<string, Promise<void>>;
  /**
   * 차례 직전에 자동으로 대화를 줄이는 참가자. 실행은 `active` 에 올라 돌지만 화면에는
   * 일하는 중이 아니라 줄이는 중으로 알리고, 압축 출력은 실시간 카드에 싣지 않는다.
   */
  compactingBeforeTurn: Set<string>;
  /**
   * 차례를 쥔 참가자 → 그 차례가 끝나는 약속. 라운드와 곁가지 차례가 같은 참가자를
   * 동시에 부르면 한 세션에서 두 실행이 돌게 되므로, 뒤에 온 쪽이 이것을 기다린다.
   */
  turnLocks: Map<string, Promise<void>>;
};

/** 라운드가 도는 동안 DB 에 적어 두는 일하던 참가자. */
type PersistedActive = { participantId: string; readOnly: boolean };

/** `rooms.loop_state` 의 모양. */
type PersistedLoopState = {
  userId: string | number | null;
  turnCount: number;
  active: PersistedActive[];
  resumeCount: number;
};

type TurnResult = {
  /** 타임라인에 올린 답. 의견 차례가 보탤 말 없이 끝나면 아무것도 올리지 않아 null 이다. */
  message: RoomMessage | null;
  handoff: RoomHandoff;
  /** 이 답이 나눠 맡긴 일. 분담이 꺼져 있거나 맡긴 게 없으면 비어 있다. */
  assignments: Array<{ participantId: string; task: RoomTask }>;
};

type TurnOptions = {
  mode: RoomTurnMode;
  /** 동시에 일하는 동안 파일을 고치지 못하게 한다. */
  readOnly: boolean;
  /** 이 답의 종류. 타임라인 카드가 이것으로 갈린다. */
  turnKind: RoomTurnKind;
  /** 분담이 켜져 있어 답에서 맡긴 일을 읽을지. */
  readAssignments: boolean;
  /** `[PASS]` 뿐인 답은 타임라인에 남기지 않는다(의견 차례). */
  dropPass: boolean;
};

const loops = new Map<string, RoomLoopState>();
let runtime: ProviderRuntimeGateway | null = null;
/**
 * 서버가 내려가는 중. 이때 끝나는 차례는 종료에 끌려 끊긴 것이라, 라운드
 * 상태를 지우거나 "일하던 참가자 없음" 으로 덮어쓰면 다시 떠서 이어 갈 수 없다.
 */
let closing = false;

/**
 * 백그라운드 작업을 남긴 채 차례를 끝낸 세션 → 그 차례가 끝난 시각(ms). 작업이
 * 끝나 프로바이더가 후속 답을 내면 그 시각 뒤의 답을 룸으로 옮긴다. 같은 세션이
 * 룸에서 다시 차례를 받으면 지운다 — 그 뒤의 답은 그 차례가 직접 거둔다.
 */
const backgroundWaits = new Map<string, number>();
/** 차례를 기다리는 동안 실행 기록부를 들여다보는 간격. 두 번 연달아 실행 중이 아니면 차례를 끝낸다. */
const DEFAULT_RUN_STALL_CHECK_MS = 20_000;
let runStallCheckMs = DEFAULT_RUN_STALL_CHECK_MS;
let stopWatchingBackgroundWork: (() => void) | null = null;

/**
 * 신호를 받은 룸이 이 시간 안에 다시 신호를 보내면 그 신호에 이어진 것으로 센다.
 * 룸은 신호 하나에 여러 차례가 돌아 실행 하나로 묶을 수 없어서다.
 */
const ROOM_SIGNAL_HOP_WINDOW_MS = 30 * 60 * 1000;

/** 빈 답으로 끝난 차례에 한 번 다시 묻는 글. */
const EMPTY_REPLY_PROMPT = '[팀 룸] 직전 차례가 빈 답으로 끝났습니다. 한 일과 결과, 남은 일을 요약해 보고하고, 마지막 줄에 넘김 표시를 쓰세요.';

/** 백그라운드 작업을 기다리느라 빈 답으로 끝난 차례에 남기는 말. */
const WAITING_FOR_BACKGROUND_TEXT = '(백그라운드 작업을 기다리는 중입니다. 작업이 끝나면 그 보고가 이 참가자의 답으로 이어서 올라옵니다.)';

/**
 * 토큰 기준을 따로 정하지 않은 룸은 맥락 창이 이만큼 차면 그 참가자의 차례 전에
 * 스스로 줄인다. 룸은 한 요청에 여럿이 답해 토큰이 빨리 쌓이고, 창이 넘치면
 * 프로바이더가 차례 도중에 줄이거나 실패한다. 차례 사이에 미리 줄이는 편이 답이
 * 끊기지 않는다.
 */
const AUTO_COMPACT_RATIO = 0.6;

/** 세션 하나의 맥락 사용량. 테스트가 가짜로 바꿔 끼운다. */
type TokenUsageReader = (sessionId: string) => Promise<{ used?: number; total?: number } | null>;

const defaultTokenUsageReader: TokenUsageReader = (sessionId) => providerTokenUsageService.getSessionTokenUsage(sessionId);
let readTokenUsage: TokenUsageReader = defaultTokenUsageReader;

/** 읽기 전용 차례에서 막는 Claude 도구. 같은 폴더를 동시에 고치지 않게 한다. */
const CLAUDE_WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

/**
 * 읽기 전용 차례에서도 "전체 허용" 참가자에게는 열어 두는 도구.
 *
 * 조사는 셸 없이 되지 않는다 — 테스트를 돌려 보고, 로그를 읽고, 파일을 세는
 * 일이 전부 여기로 간다. 셸로 파일을 고칠 수도 있지만 그건 쓰기 도구를 막는
 * 것과 같은 성격의 약속이고, 차례마다 승인 창을 띄워 라운드를 멈추는 것보다
 * 낫다. 승인을 받고 싶으면 그 참가자를 "매번 묻기" 로 두면 된다.
 */
const READ_ONLY_SHELL_TOOLS = ['Bash', 'BashOutput', 'KillShell', 'Task', 'TodoRead'];

/**
 * 읽기 전용 차례에서도 권한 설정과 상관없이 열어 두는 도구.
 *
 * 역할 지시에 "○○ 스킬을 써라" 라고 적어 두는 일이 흔한데, 스킬은 지시문을
 * 읽어 올 뿐이라 막을 이유가 없다. 이것이 빠져 있으면 의견·분담 차례에서
 * 스킬 하나에 승인 창이 떠 라운드가 멈춘다. 스킬 안에서 고치려 해도 쓰기
 * 도구는 그대로 막히고, 셸은 위 규칙을 따른다.
 */
const READ_ONLY_ROOM_TOOLS = ['Skill'];

function getLoop(roomId: string): RoomLoopState {
  let loop = loops.get(roomId);
  if (!loop) {
    loop = {
      running: false,
      halted: false,
      active: new Map(),
      phase: 'idle',
      turnCount: 0,
      pendingUserMessage: false,
      pendingMessageIds: [],
      mainSpeakerId: null,
      interruptedSessions: new Set(),
      releaseWaiters: new Map(),
      sideTurns: new Set(),
      userId: null,
      readOnlyActive: new Set(),
      inRound: false,
      resumeCount: 0,
      resume: null,
      compacting: new Map(),
      compactingBeforeTurn: new Set(),
      turnLocks: new Map(),
    };
    loops.set(roomId, loop);
  }
  return loop;
}

/**
 * 마지막으로 매긴 상태 순서. 시각에서 시작해 서버가 다시 떠도 앞선 값보다 작아지지
 * 않는다 — 화면은 더 작은 순서의 상태를 버리기 때문이다.
 */
let lastStateRevision = 0;

function nextStateRevision(): number {
  lastStateRevision = Math.max(Date.now(), lastStateRevision + 1);
  return lastStateRevision;
}

function readState(roomId: string, maxAutoTurns: number): RoomRuntimeState {
  const loop = loops.get(roomId);
  // 차례 전에 줄이는 참가자는 일하는 목록에서 빼 화면이 압축 출력을 그리지 않게 한다.
  const working = loop ? [...loop.active].filter(([participantId]) => !loop.compactingBeforeTurn.has(participantId)) : [];
  const participantIds = working.map(([participantId]) => participantId);
  const sessionIds = working.map(([, sessionId]) => sessionId);
  return {
    status: loop?.running ? 'running' : 'idle',
    activeParticipantId: participantIds[0] ?? null,
    activeSessionId: sessionIds[0] ?? null,
    activeParticipantIds: participantIds,
    activeSessionIds: sessionIds,
    phase: loop?.running ? loop.phase : 'idle',
    turnCount: loop?.turnCount ?? 0,
    maxAutoTurns,
    pendingUserMessage: loop?.pendingUserMessage ?? false,
    pendingMessageId: loop?.pendingMessageIds.at(-1) ?? null,
    compactingParticipantIds: loop ? [...new Set([...loop.compacting.keys(), ...loop.compactingBeforeTurn])] : [],
    revision: nextStateRevision(),
  };
}

function isShuttingDown(): boolean {
  return closing || activeRunJournal.isStopping();
}

/**
 * 라운드가 도는 중이면 그 상태를 DB 에 적는다. 상태가 바뀔 때마다
 * `broadcastState` 가 부르므로, 서버가 언제 내려가든 마지막 모습이 남는다.
 */
function persistLoopState(roomId: string): void {
  const loop = loops.get(roomId);
  if (!loop?.inRound || isShuttingDown()) {
    return;
  }
  const state: PersistedLoopState = {
    userId: loop.userId,
    turnCount: loop.turnCount,
    active: [...loop.active.keys()].map((participantId) => ({
      participantId,
      readOnly: loop.readOnlyActive.has(participantId),
    })),
    resumeCount: loop.resumeCount,
  };
  try {
    roomsDb.setLoopState(roomId, JSON.stringify(state));
  } catch (error) {
    console.error('[Rooms] Failed to record the round state', { roomId, error: error instanceof Error ? error.message : String(error) });
  }
}

function broadcastState(room: RoomRow): void {
  persistLoopState(room.room_id);
  broadcastRoomFrame({ kind: 'room_state', roomId: room.room_id, state: readState(room.room_id, room.max_auto_turns) });
}

function parsePersistedLoopState(value: string | null | undefined): PersistedLoopState | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<PersistedLoopState>;
    return {
      userId: parsed.userId ?? null,
      turnCount: typeof parsed.turnCount === 'number' ? parsed.turnCount : 0,
      active: Array.isArray(parsed.active)
        ? parsed.active.filter((entry): entry is PersistedActive => typeof entry?.participantId === 'string')
          .map((entry) => ({ participantId: entry.participantId, readOnly: entry.readOnly === true }))
        : [],
      resumeCount: typeof parsed.resumeCount === 'number' ? parsed.resumeCount : 0,
    };
  } catch {
    return null;
  }
}

/**
 * 지금 차례가 돌아오는 참가자. 명단에서 기다리는 멤버는 빠진다 — 그들은
 * `@이름` 으로 불려야 들어온다.
 */
function loadParticipants(room: RoomRow): RoomParticipant[] {
  return listActiveParticipants(room);
}

/** 발언자 이름을 붙일 전원. 명단 멤버와 퇴장한 참가자까지 넣는다. */
function listAllSpeakers(room: RoomRow): RoomParticipant[] {
  return [
    ...listRoster(room),
    ...roomsDb.listFormerParticipants(room.room_id).map((row) => toRoomParticipant(row, room)),
  ];
}

/**
 * 프롬프트에 다 옮기지 못하는 긴 메시지의 원문을 파일로 남기고 그 경로를 돌려준다.
 * 받는 참가자가 잘린 뒷부분을 직접 읽을 수 있게 한다. 앱 DB 옆에 둔다.
 */
function writeFullTexts(roomId: string, messages: RoomMessage[]): Map<number, string> {
  const paths = new Map<number, string>();
  const long = messages.filter((message) => message.text.length > MAX_MESSAGE_CHARS);
  if (long.length === 0) return paths;
  try {
    const directory = path.join(path.dirname(getDatabasePath()), 'room-messages', roomId);
    mkdirSync(directory, { recursive: true });
    for (const message of long) {
      const file = path.join(directory, `${message.id}.md`);
      writeFileSync(file, message.text, 'utf8');
      paths.set(message.id, file);
    }
  } catch (error) {
    console.warn('[Rooms] 긴 메시지 원문을 남기지 못했습니다', { roomId, error: error instanceof Error ? error.message : String(error) });
  }
  return paths;
}

/** 프로바이더가 차례 뒤에도 계속 도는 일로 보는 도구. 런타임의 판정과 같다. */
const DEFERRED_WORK_TOOLS = new Set(['Monitor', 'ScheduleWakeup', 'CronCreate', 'TaskCreate']);

/** 이번 차례가 끝난 뒤에도 도는 백그라운드 작업을 걸었는지. */
function turnStartedBackgroundWork(sessionId: string): boolean {
  const events = chatRunRegistry.replayEvents(sessionId, 0) as NormalizedMessage[];
  return events.some((event) => {
    if (event.kind !== 'tool_use' || !event.toolName) return false;
    if (event.toolName === 'Bash') {
      return (event.toolInput as { run_in_background?: unknown } | undefined)?.run_in_background === true;
    }
    return DEFERRED_WORK_TOOLS.has(event.toolName);
  });
}

/**
 * 이 턴이 남긴 답. 도구 사이사이 남긴 말까지 이어서 타임라인에 올리고, 넘김
 * 표시는 마지막 말에서만 읽는다. 스트리밍 조각은 확정된 `text` 와 내용이
 * 겹치므로 보지 않는다.
 */
function readTurnTexts(sessionId: string): { all: string; last: string; errors: string[] } {
  const events = chatRunRegistry.replayEvents(sessionId, 0) as NormalizedMessage[];
  const texts = events
    // 대화를 줄인 요약은 이 턴의 답이 아니다 — 거기 적힌 신호·예약 문법을 읽으면 안 된다.
    .filter((event) => event.kind === 'text' && event.role === 'assistant' && !event.isCompactSummary && event.content?.trim())
    .map((event) => event.content!.trim());
  const errors = events
    .filter((event) => event.kind === 'error' && event.content?.trim())
    .map((event) => event.content!.trim());
  return { all: texts.join('\n\n'), last: texts.at(-1) ?? '', errors };
}

/**
 * 차례를 도는 참가자. 명단에서 기다리는 멤버와 달리 세션이 반드시 있다 —
 * `runParticipantTurn` 이 불러오면서 없으면 그 자리에서 만든다.
 */
type SpeakingParticipant = RoomParticipant & { sessionId: string };

/**
 * 이 차례에 쓰는 권한.
 *
 * 보통의 차례는 참가자 설정을 그대로 쓴다. 분담 중 수정을 맡지 않은 차례는
 * 거기에 더해 파일을 고치지 못한다 — 같은 폴더를 둘이 동시에 고치면 서로
 * 덮어쓰기 때문이다.
 *
 * 그 "고치지 못한다" 가 **물어본다** 가 되어서는 안 된다. 라운드는 사람이
 * 보고 있지 않아도 끝까지 돌아야 하는데, 조사하러 간 참가자가 `Bash` 하나에
 * 막혀 승인 창을 띄우면 거기서 멈춘 채 사람을 기다린다. 그래서 "전체 허용"
 * 을 고른 참가자는 읽기 전용 차례에서도 묻지 않고, 쓰기 도구만 거절당한다.
 *
 * Claude 쪽에서 `bypassPermissions` 를 쓰지 않는 이유가 있다. 그 모드는
 * 승인 콜백을 통째로 건너뛰어 `disallowedTools` 가 무시된다(런타임의
 * `canUseTool` 주석 참고). 쓰기를 막으려면 허용 목록을 직접 짜야 한다.
 */
function resolveTurnPermissions(me: RoomParticipant, readOnly: boolean): AnyRecord {
  const mode = parseRoomPermissionMode(me.permissionMode);
  if (!readOnly) {
    return resolveTelegramRunPermissions(mode);
  }
  // Codex 는 읽기 전용 샌드박스가 있어 OS 가 막는다. 묻지 않고 거절한다.
  if (me.provider === 'codex') {
    return { permissionMode: 'readOnly' };
  }
  const allowedTools = [...TELEGRAM_READ_ONLY_TOOLS, ...READ_ONLY_ROOM_TOOLS];
  if (mode === 'full') {
    // 읽기만 하는 차례에도 조사에는 셸이 필요하다. 이것이 없어서 매번 물었다.
    allowedTools.push(...READ_ONLY_SHELL_TOOLS);
  }
  return {
    toolsSettings: {
      allowedTools,
      disallowedTools: me.provider === 'claude' ? [...CLAUDE_WRITE_TOOLS] : [],
      skipPermissions: false,
      // 설정 화면에 저장된 규칙은 디스패치에서 합친다. 이 표시가 셸·쓰기 규칙을 거른다.
      readOnlyTurn: true,
    },
  };
}

/** 이 참가자가 아직 읽지 않은, 다른 사람의 글이 있는지. */
function hasUnreadFromOthers(room: RoomRow, participant: RoomParticipant): boolean {
  const row = roomsDb.listParticipants(room.room_id).find((candidate) => candidate.participant_id === participant.participantId);
  return roomsDb.listMessagesAfter(room.room_id, row?.last_seen_message_id ?? 0)
    .some((message) => message.speaker !== participant.participantId);
}

/**
 * 참가자 한 명의 차례를 다른 차례와 겹치지 않게 돌린다. 그 참가자가 이미 다른
 * 흐름에서 일하는 중이면 끝나기를 기다린 뒤 시작한다.
 *
 * 여러 흐름이 한 참가자를 동시에 부르면 앞선 차례가 글을 다 읽어 간다. 뒤따른
 * 부름은 답할 것이 없으니 돌리지 않고 그 흐름을 끝낸다 — 돌리면 "(새 메시지
 * 없음)" 프롬프트로 같은 답을 되풀이하고 턴만 쓴다. 넘김은 실제로 돈 차례가 잇는다.
 * 기다리지 않은 차례는 새 글이 없어도 돈다 — 의견 차례에서 글을 읽은 참가자가
 * 순서대로 받는 제 차례가 그렇다.
 */
async function runParticipantTurn(room: RoomRow, participant: RoomParticipant, loop: RoomLoopState, options: TurnOptions): Promise<TurnResult> {
  let held = loop.turnLocks.get(participant.participantId);
  const waitedBehindAnotherTurn = Boolean(held);
  while (held) {
    await held;
    held = loop.turnLocks.get(participant.participantId);
  }
  let release!: () => void;
  loop.turnLocks.set(participant.participantId, new Promise<void>((resolve) => { release = resolve; }));
  try {
    // 기다리는 사이 정지를 눌렀다. 차례를 시작하지 않는다.
    if (waitedBehindAnotherTurn && loop.halted) {
      return { message: null, handoff: { kind: 'none' }, assignments: [] };
    }
    if (waitedBehindAnotherTurn && options.mode.kind === 'turn' && !hasUnreadFromOthers(room, participant)) {
      console.log('[Rooms] 새 글이 없어 차례를 건너뜁니다', { roomId: room.room_id, participantId: participant.participantId });
      // 부른 쪽이 이 차례를 미리 세었다. 돌지 않은 차례는 한도에서 빼 준다.
      loop.turnCount = Math.max(0, loop.turnCount - 1);
      broadcastState(room);
      return { message: null, handoff: { kind: 'none' }, assignments: [] };
    }
    return await runParticipantTurnNow(room, participant, loop, options);
  } finally {
    loop.turnLocks.delete(participant.participantId);
    release();
  }
}

async function runParticipantTurnNow(room: RoomRow, participant: RoomParticipant, loop: RoomLoopState, options: TurnOptions): Promise<TurnResult> {
  if (!runtime) {
    throw new Error('Room engine is not initialized.');
  }

  // 쉬는 동안 따로 줄이던 참가자다. 한 세션에서 두 실행을 돌릴 수 없으므로 끝나기를 기다린다.
  await loop.compacting.get(participant.participantId);

  // 명단에서 기다리던 멤버라면 여기서 들어온다. 세션이 없으면 그 자리에서 생긴다.
  const summoned = summonParticipant(room, participant);
  if (!summoned.sessionId) {
    throw new Error(`Room participant "${summoned.displayName}" has no session.`);
  }
  const me: SpeakingParticipant = { ...summoned, sessionId: summoned.sessionId };

  if (room.auto_compact !== 0) {
    await compactIfNearlyFull(room, me, loop);
    if (loop.halted) {
      // 줄이는 동안 정지를 눌렀다. 차례를 시작하지 않는다.
      return { message: null, handoff: { kind: 'none' }, assignments: [] };
    }
  }

  const participants = loadParticipants(room);
  const standby = listStandbyMembers(room);
  const meRow = roomsDb.listParticipants(room.room_id).find((row) => row.participant_id === me.participantId);
  const lastSeen = meRow?.last_seen_message_id ?? 0;
  const unread = roomsDb.listMessagesAfter(room.room_id, lastSeen).map(toRoomMessage);
  // 자기 답은 이미 자기 세션에 있다.
  const isFirstTurn = lastSeen === 0 && !unread.some((message) => message.speaker === me.participantId);
  // 새 세션의 첫 차례에는 지난 대화를 넘기지 않는다. 지금 오가는 대화만 준다.
  const othersUnread = unread.filter((message) => message.speaker !== me.participantId);
  const delta = isFirstTurn ? trimFirstTurnDelta(othersUnread) : othersUnread;
  // 사용자가 참가자 설정을 고친 뒤 아직 알리지 않았으면 이번 차례에 다시 안내한다.
  const roleChanged = !isFirstTurn && Boolean(meRow?.role_dirty);
  const readThroughId = unread.at(-1)?.id ?? lastSeen;

  // 상한은 도는 중에도 바뀔 수 있어 차례마다 새로 읽는다.
  const maxAutoTurns = roomsDb.getRoom(room.room_id)?.max_auto_turns ?? room.max_auto_turns;
  const host = room.host_led !== 0 ? listRoster(room).find((participant) => participant.isHost) : undefined;
  const prompt = buildTurnPrompt({
    me,
    participants,
    standby,
    speakers: listAllSpeakers(room),
    fullTextPaths: writeFullTexts(room.room_id, delta),
    roomAddress: shortSessionId(room.host_session_id),
    delta,
    isFirstTurn,
    roleChanged,
    mode: options.mode,
    turn: { count: loop.turnCount, max: maxAutoTurns },
    hostLed: host ? { hostName: host.displayName } : null,
    schedules: scheduledMessagesDb.listPendingForSession(room.host_session_id).map((row) => ({
      id: row.id,
      at: new Date(row.scheduled_for),
      content: row.content,
    })),
  });
  if (isFirstTurn || roleChanged) {
    // 안내가 프롬프트에 실렸으므로 표시를 내린다. 차례가 실패해도 다시 보내지는
    // 않지만, 그 경우 사용자가 다시 고치거나 다음 안내 때 따라온다.
    roomsDb.clearParticipantRoleDirty(me.participantId);
  }
  // 사용자가 그동안 붙인 파일. 참가자마다 자기가 아직 못 본 글의 것만 받는다.
  const attachments = delta.filter((message) => message.speaker === 'user').flatMap((message) => message.attachments);

  // 이 세션이 룸에서 다시 차례를 받았다. 기다리던 백그라운드 보고는 이 차례가 거둔다.
  backgroundWaits.delete(me.sessionId);
  let interrupted = false;
  try {
    let result = await runTurnInSession(room, me, loop, prompt, attachments, options.readOnly);

    // 이 차례에 보낸 데까지는 읽은 것이다. 일하는 동안 들어온 사용자 글은 그 뒤에
    // 있으므로 다음 차례에 간다.
    roomsDb.markParticipantSeen(me.participantId, readThroughId);

    let waitingForBackground = false;
    const endedEmpty = result.started && !result.error && !loop.halted
      && !loop.interruptedSessions.has(me.sessionId) && !readTurnTexts(me.sessionId).all;
    if (endedEmpty && !options.dropPass) {
      if (turnStartedBackgroundWork(me.sessionId)) {
        // 백그라운드 작업을 걸고 기다리는 중이다. 다시 물으면 새 차례가 그 대기를
        // 밀어내 작업이 끊길 수 있으므로 묻지 않고, 끝나면 보고를 룸으로 옮긴다.
        waitingForBackground = true;
      } else {
        // 할 말 없이 끝났다. 그대로 "(응답 없음)" 으로 넘기면 받는 쪽은 무슨 일이
        // 있었는지 모른다. 한 번만 다시 묻는다.
        console.log('[Rooms] 빈 답으로 끝나 한 번 다시 묻습니다', { roomId: room.room_id, participantId: me.participantId });
        result = await runTurnInSession(room, me, loop, EMPTY_REPLY_PROMPT, [], options.readOnly);
      }
    }

    // 기록하면서 표시가 지워지므로 먼저 읽어 둔다.
    interrupted = loop.interruptedSessions.has(me.sessionId);
    const recorded = recordTurnReply(room, me, loop, result, {
      ...options,
      task: options.mode.kind === 'task' ? options.mode.task : undefined,
      emptyText: waitingForBackground ? WAITING_FOR_BACKGROUND_TEXT : undefined,
    });
    if (turnStartedBackgroundWork(me.sessionId)) {
      backgroundWaits.set(me.sessionId, Date.now());
    }
    return recorded;
  } finally {
    finishActiveTurn(room, me, loop);
    if (!interrupted) {
      releaseWaitingMessages(room, me, loop);
    }
  }
}

/**
 * 맥락 창이 많이 찼으면 이 참가자의 차례 전에 `/compact` 로 줄인다.
 *
 * 프로바이더 세션의 기록은 그쪽 파일에 있어 앱이 골라 지울 수 없다. 대신
 * 프로바이더가 지난 대화를 요약해 불필요한 부분을 덜어내게 한다. 룸
 * 타임라인은 DB 에 그대로 있으므로 오간 말이 사라지지는 않는다.
 *
 * 사용량을 읽지 못하거나 줄이지 못해도 차례는 그대로 돈다. 압축은 살림이지
 * 차례의 조건이 아니다.
 */
async function compactIfNearlyFull(room: RoomRow, me: SpeakingParticipant, loop: RoomLoopState): Promise<void> {
  if (!COMPACTABLE_PROVIDERS.has(me.provider)) {
    return;
  }
  // 기준은 도는 중에도 바뀔 수 있어 차례마다 새로 읽는다.
  const current = roomsDb.getRoom(room.room_id) ?? room;
  const policy = {
    everyTurns: Number(current.auto_compact_every_turns ?? 0),
    tokens: Number(current.auto_compact_tokens ?? 0),
    fallbackRatio: AUTO_COMPACT_RATIO,
  };
  const compactState = sessionsDb.getAutoCompactState(me.sessionId);
  const turnsSinceCompact = compactState?.turnsSinceCompact ?? 0;
  // 줄인 뒤 아직 차례가 돌지 않았다. 사용량은 줄이기 전 값으로 남아 있으니 다시 줄이지 않는다.
  if (compactState?.awaitingTurnAfterCompact) {
    return;
  }
  let usage: { used?: number; total?: number } | null = null;
  if (!(policy.everyTurns > 0 && turnsSinceCompact >= policy.everyTurns) && autoCompactNeedsUsage(policy)) {
    try {
      usage = await readTokenUsage(me.sessionId);
    } catch {
      // 아직 기록이 없는 새 세션이면 읽을 사용량도 없다.
    }
  }
  const reason = decideAutoCompact(policy, { turnsSinceCompact, used: usage?.used, total: usage?.total });
  if (!reason) {
    return;
  }

  console.log('[Rooms] 자동 압축 기준에 걸려 차례 전에 줄입니다', {
    roomId: room.room_id,
    participantId: me.participantId,
    reason,
    turnsSinceCompact,
    used: usage?.used,
    total: usage?.total,
  });
  loop.compactingBeforeTurn.add(me.participantId);
  try {
    await runTurnInSession(room, me, loop, COMPACT_COMMAND, [], false);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[Rooms] Auto compaction failed', { roomId: room.room_id, participant: me.displayName, error: message });
  } finally {
    loop.compactingBeforeTurn.delete(me.participantId);
    loop.active.delete(me.participantId);
    loop.readOnlyActive.delete(me.participantId);
    broadcastState(room);
    // 토큰 표시가 줄어든 값으로 다시 읽히게 한다.
    broadcastRoomFrame({ kind: 'room_updated', roomId: room.room_id });
  }
}

/**
 * 일하는 중 표시를 내린다. 답을 타임라인에 올린 뒤에 부른다 — 화면은 이 참가자가
 * 목록에서 빠지는 것을 보고 실시간 출력을 닫으므로, 답보다 먼저 빠지면 그 사이
 * 출력이 사라졌다가 답이 뒤늦게 나타난다.
 */
function finishActiveTurn(room: RoomRow, me: SpeakingParticipant, loop: RoomLoopState): void {
  loop.active.delete(me.participantId);
  loop.readOnlyActive.delete(me.participantId);
  broadcastState(room);
}

/**
 * 방금 차례를 끝낸 참가자를 기다리던 글을 바로 보낸다.
 *
 * 메인 루프는 자기 차례 경계에서만 글을 받는다. 그래서 곁가지로 일하던 참가자가
 * 끝나 쉬고 있어도, 상관없는 메인 차례가 끝날 때까지 글이 대기로 남았다. 메인
 * 루프가 돌리던 참가자는 뺀다 — 그 글은 곧바로 메인 루프가 받아 흐름을 넘긴다.
 * 끼어들기로 끊긴 차례도 같은 까닭으로 부르지 않는다.
 */
function releaseWaitingMessages(room: RoomRow, me: SpeakingParticipant, loop: RoomLoopState): void {
  if (loop.halted || loop.mainSpeakerId === me.participantId) {
    return;
  }
  const roster = listRoster(room);
  for (const messageId of [...loop.pendingMessageIds]) {
    const message = roomsDb.listMessagesAfter(room.room_id, messageId - 1).find((row) => row.id === messageId);
    const targets = message ? pickSpeakersForUserMessage(message.text, roster) : [];
    if (!targets.some((target) => target.participantId === me.participantId)) {
      continue;
    }
    loop.pendingMessageIds = loop.pendingMessageIds.filter((id) => id !== messageId);
    loop.pendingUserMessage = loop.pendingMessageIds.length > 0;
    startSideTurn(room, targets, loop);
  }
}

/**
 * 참가자 세션에서 한 차례를 돌린다. 모델과 추론 강도는 그 세션에 적힌 것을
 * 먼저 쓴다 — 참가자 설정에서 바꾼 값이 세션에 적히고, 여기서 초대할 때의
 * 값을 다시 실으면 실행이 그 값으로 되돌려 적어 버린다.
 */
async function runTurnInSession(
  room: RoomRow,
  me: SpeakingParticipant,
  loop: RoomLoopState,
  content: string,
  attachments: RoomAttachment[],
  readOnly: boolean,
): Promise<{ started: boolean; error: string | null }> {
  if (!runtime) {
    throw new Error('Room engine is not initialized.');
  }
  // 앞 차례 끝에 늦게 닿은 끼어들기 표시가 이 차례를 중단으로 만들지 않게 한다.
  loop.interruptedSessions.delete(me.sessionId);
  loop.active.set(me.participantId, me.sessionId);
  if (readOnly) {
    loop.readOnlyActive.add(me.participantId);
  } else {
    loop.readOnlyActive.delete(me.participantId);
  }
  broadcastState(room);

  const session = sessionsDb.getSessionById(me.sessionId);
  const model = session?.model || me.model;
  const effort = session?.effort;
  const claudeAccountId = session?.claude_account_id || me.claudeAccountId;
  // 끼어들기가 오면 실행이 끝나기를 기다리지 않고 바로 놓는다. 끊긴 실행이 뒤늦게
  // 끝나도 그 결과는 버린다 — 이 차례는 이미 중단으로 남는다.
  const released = new Promise<{ started: boolean; error: string | null }>((resolve) => {
    loop.releaseWaiters.set(me.sessionId, () => resolve({ started: true, error: null }));
  });
  const run = runDetachedChatTurn(
    {
      sessionId: me.sessionId,
      userId: loop.userId,
      content,
      options: {
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(claudeAccountId ? { claudeAccountId } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...resolveTurnPermissions(me, readOnly),
      },
      // 서버가 다시 뜨면 이 차례는 룸이 자기 흐름대로 이어 간다.
      owner: 'room',
    },
    { runtime, isSessionHandedToTelegram },
  );
  // 프로바이더는 턴이 끝나도 백그라운드 작업이 보고하러 올 때까지 프로세스를 길게는
  // 30분 붙잡아 둔다. 실행이 다 풀릴 때까지 기다리면 답은 이미 끝났는데 룸에는 그동안
  // 내내 "답하는 중" 으로 남는다. 턴의 마지막 `complete` 가 지나가면 차례를 끝낸다.
  let stopWatchingTurn = () => {};
  const turnSettled = new Promise<{ started: boolean; error: string | null }>((resolve) => {
    stopWatchingTurn = chatRunRegistry.onRunSettled((sessionId) => {
      if (sessionId === me.sessionId) {
        resolve({ started: true, error: null });
      }
    });
  });
  // 실행 기록부에서 이 세션의 실행이 사라졌거나 끝났는데 위 셋 중 아무것도 오지 않는
  // 경우가 있었다 — 프로세스는 없는데 룸에는 "답하는 중" 이 끝없이 남고, 라운드도 닫히지
  // 않았다. 실행 중이 아닌 것이 두 번 연달아 보이면 차례를 끝낸다.
  let stopStallCheck = () => {};
  const stalled = new Promise<{ started: boolean; error: string | null }>((resolve) => {
    let idleChecks = 0;
    const timer = setInterval(() => {
      const current = chatRunRegistry.getRun(me.sessionId);
      idleChecks = current && current.status === 'running' ? 0 : idleChecks + 1;
      if (idleChecks >= 2) {
        console.warn('[Rooms] 실행이 끝났는데 차례가 풀리지 않아 끝냅니다', {
          roomId: room.room_id,
          participantId: me.participantId,
          sessionId: me.sessionId,
        });
        resolve({ started: true, error: null });
      }
    }, runStallCheckMs);
    timer.unref?.();
    stopStallCheck = () => clearInterval(timer);
  });
  try {
    return await Promise.race([run, released, turnSettled, stalled]);
  } finally {
    stopWatchingTurn();
    stopStallCheck();
    loop.releaseWaiters.delete(me.sessionId);
  }
}

/** `[PASS]` 한 줄뿐인 답인지. 의견 차례에서 보탤 말이 없다는 뜻이다. */
function isOnlyPass(text: string): boolean {
  return /^\s*\[PASS\]\s*$/iu.test(text);
}

/** 끝난 차례의 답을 타임라인에 올린다. 의견 차례의 `[PASS]` 는 올리지 않는다. */
function recordTurnReply(
  room: RoomRow,
  me: SpeakingParticipant,
  loop: RoomLoopState,
  result: { started: boolean; error: string | null },
  options: Pick<TurnOptions, 'turnKind' | 'readAssignments' | 'dropPass'> & { task?: RoomTask; emptyText?: string },
): TurnResult {
  const texts = result.started ? readTurnTexts(me.sessionId) : { all: '', last: '', errors: [] };
  let status: RoomMessage['status'] = 'complete';
  let text = texts.all;
  if (loop.halted || loop.interruptedSessions.has(me.sessionId)) {
    loop.interruptedSessions.delete(me.sessionId);
    status = 'aborted';
    text = text || '(중단됨)';
  } else if (!result.started || (!text && (result.error || texts.errors.length))) {
    // 실패로 보는 것은 받아 낸 말이 없을 때다. 예전에는 `result.error` 만 있으면
    // 답이 멀쩡히 와 있어도 실패로 적었는데, 룸은 완료되지 않은 차례에서 멈추므로
    // 화면에는 답이 보이는데 다음 차례가 오지 않는 모습이 됐다. 프로바이더마다
    // 끝맺는 방식이 달라 한쪽에서만 그런 꼬리가 붙기도 한다.
    status = 'error';
    text = text || `(실행 실패) ${result.error ?? texts.errors.join('\n') ?? ''}`.trim();
  } else if (!text) {
    text = options.emptyText ?? '(응답 없음)';
  }

  if (status === 'complete' && result.error) {
    // 답은 끝까지 왔고 차례도 이어 간다. 다만 런타임이 탈 없이 끝나지는 않았다는
    // 사실까지 지울 이유는 없다.
    console.warn('[Rooms] 답은 받았지만 런타임이 오류로 끝났습니다', {
      roomId: room.room_id,
      participantId: me.participantId,
      sessionId: me.sessionId,
      error: result.error,
    });
  }

  // 넘김과 맡긴 일은 명단 멤버도 가리킬 수 있다. 그것이 "부르기" 다.
  const roster = listRoster(room);
  // 넘김 표시와 맡긴 일은 끝까지 해낸 답에서만 읽는다. 끊기거나 실패한 답은 뜻이 없다.
  const handoff: RoomHandoff = status === 'complete'
    ? parseHandoff(texts.last, roster, me.participantId)
    : { kind: 'none' };
  const assignments = status === 'complete' && options.readAssignments
    ? parseAssignments(texts.all, roster, texts.last)
    : [];

  // 의견 차례는 보탤 말이 없거나 실패했으면 흔적을 남기지 않는다. 의견은 덧붙임이라
  // 빠져도 흐름이 끊기지 않는다.
  if (options.dropPass && (status !== 'complete' || isOnlyPass(text))) {
    return { message: null, handoff, assignments: [] };
  }

  const turnKind: RoomTurnKind = assignments.length > 0 ? 'plan' : options.turnKind;
  const row = roomsDb.insertMessage({
    roomId: room.room_id,
    speaker: me.participantId,
    text,
    status,
    sessionId: me.sessionId,
    finalText: texts.last || null,
    handoff: assignments.length > 0 ? null : serializeHandoff(handoff.kind === 'none' ? null : handoff),
    turnKind,
    task: options.task ? JSON.stringify(options.task) : null,
  });
  const message = toRoomMessage(row);
  broadcastRoomFrame({ kind: 'room_message', roomId: room.room_id, message });
  if (status === 'complete') {
    // 예약 줄은 답의 어디에 있어도 읽는다. 중간에 적고 마지막엔 요약만 남기는 답이 있다.
    scheduleFollowUps(room, me, loop, texts.all);
    stopParticipantsByHost(room, me, loop, texts.all);
  }
  return { message, handoff, assignments };
}

/**
 * 답에 남긴 예약 줄을 예약 메시지로 건다. 원래 대화 세션 앞으로 걸어 두면, 때가
 * 됐을 때 예약 디스패처가 그 세션이 룸인 것을 보고 룸 메시지로 올린다 — 그래서
 * 서버가 그 사이 내려갔다 떠도 예약은 남는다. 사용자 화면의 예약 목록에도 같이
 * 보여 취소할 수 있다.
 */
function scheduleFollowUps(room: RoomRow, me: RoomParticipant, loop: RoomLoopState, text: string): void {
  // 지우기를 먼저 한다. "지우고 새로 걸기" 가 한 답에 함께 오면 새 예약이 남아야 한다.
  const cancelIds = parseScheduleCancels(text);
  const pendingBefore = scheduledMessagesDb.listPendingForSession(room.host_session_id);
  let changed = false;
  for (const shortId of cancelIds) {
    // 짧은 번호로 찾는다. 두 개 이상에 걸리면 무엇을 지울지 모르므로 손대지 않는다.
    const matches = pendingBefore.filter((row) => shortScheduleId(row.id).startsWith(shortId) || row.id.toLowerCase().startsWith(shortId));
    if (matches.length !== 1) {
      console.warn('[Rooms] 예약 취소 번호가 맞지 않아 지우지 않았습니다', { roomId: room.room_id, shortId, matches: matches.length });
      continue;
    }
    if (scheduledMessagesDb.cancel(matches[0].user_id, matches[0].id)) {
      changed = true;
    }
  }

  const schedules = parseSchedules(text, me, new Date(), listRoster(room));
  if (schedules.length > 0) {
    const userId = Number(loop.userId);
    if (!Number.isInteger(userId)) {
      console.warn('[Rooms] 예약을 건 사용자를 알 수 없어 예약하지 않았습니다', { roomId: room.room_id, participantId: me.participantId });
    } else {
      const pending = scheduledMessagesDb.listPendingForSession(room.host_session_id);
      const sameMinute = (a: Date, b: Date) => Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);
      for (const schedule of schedules) {
        // 이미 걸린 것과 같은 분·같은 내용이면 다시 걸지 않는다. 참가자가 차례마다
        // 같은 예약 줄을 되풀이해 적어 같은 예약이 여러 번 쌓이던 것을 막는다.
        if (pending.some((row) => row.content === schedule.content && sameMinute(new Date(row.scheduled_for), schedule.at))) {
          continue;
        }
        pending.push(scheduledMessagesDb.create({
          userId,
          sessionId: room.host_session_id,
          content: schedule.content,
          options: { roomScheduledBy: me.participantId },
          scheduledFor: schedule.at,
        }));
        changed = true;
      }
    }
  }

  // 룸 밖의 대화로 보내는 신호. 보낸 곳은 룸(방장 세션)이라, 받은 쪽의 답신은 룸으로 온다.
  if (parseSignalLines(text, new Date()).length > 0) {
    const userId = Number(loop.userId);
    if (!Number.isInteger(userId)) {
      console.warn('[Rooms] 신호를 보낸 사용자를 알 수 없어 보내지 않았습니다', { roomId: room.room_id, participantId: me.participantId });
    } else {
      const sent = sendSignalsFromReply({
        sessionId: room.host_session_id,
        userId,
        text,
        previousHop: peekSignalHop(room.host_session_id, ROOM_SIGNAL_HOP_WINDOW_MS),
        // 룸에 일을 맡긴 대화로 보내는 것은 회신이다. 그쪽이 다시 자동 회신하지 않는다.
        replyTo: peekSignalSender(room.host_session_id, ROOM_REPLY_WINDOW_MS),
      });
      if (sent.length > 0) {
        changed = true;
      }
    }
  }

  if (changed) {
    broadcastRoomFrame({ kind: 'room_updated', roomId: room.room_id });
  }
}

function latestUserMessageText(roomId: string): string {
  return roomsDb.getLatestUserMessage(roomId)?.text ?? '';
}

/** 분담이 켜져 있는지. 혼자 남은 룸에서는 나눌 상대가 없다. */
function canSplitWork(room: RoomRow, participants: RoomParticipant[]): boolean {
  return room.split_work !== 0 && participants.length > 1;
}

/**
 * 맡긴 일을 동시에 돌린다. 각자 끝나는 대로 타임라인에 올라간다. `canEdit`
 * 이 아닌 참가자는 읽기 전용이다.
 */
async function runAssignments(
  room: RoomRow,
  lead: RoomParticipant,
  assignments: TurnResult['assignments'],
  loop: RoomLoopState,
  inOrder = false,
): Promise<void> {
  const roster = listRoster(room);
  loop.phase = 'working';
  if (inOrder) {
    // 분담 모드가 아니면 부른 순서대로 한 명씩 한다. 한 번에 한 명이라 누구나 고칠 수 있다.
    for (const { participantId, task } of assignments) {
      if (loop.halted || loop.pendingUserMessage) return;
      const assignee = roster.find((participant) => participant.participantId === participantId);
      if (!assignee) continue;
      await runParticipantTurn(room, assignee, loop, {
        mode: { kind: 'task', task: { ...task, canEdit: true }, leadName: lead.displayName, inOrder: true },
        readOnly: false,
        turnKind: 'task',
        readAssignments: false,
        dropPass: false,
      });
    }
    return;
  }
  await Promise.all(assignments.map(async ({ participantId, task }) => {
    const assignee = roster.find((participant) => participant.participantId === participantId);
    if (!assignee) return;
    // 혼자 맡은 일이면 막을 이유가 없다. 여럿이 동시에 돌 때만 수정을 한 명으로 줄인다.
    const readOnly = assignments.length > 1 && !task.canEdit;
    await runParticipantTurn(room, assignee, loop, {
      mode: { kind: 'task', task: { ...task, canEdit: !readOnly }, leadName: lead.displayName },
      readOnly,
      turnKind: 'task',
      readAssignments: false,
      dropPass: false,
    });
  }));
}

/**
 * 서버 재시작으로 끊긴 차례를 마무리한다. 방장이 아닌 참가자들은 하던 일을
 * 동시에 마저 하고(끊길 때와 같은 권한으로), 결과는 타임라인에 올라간다.
 * 방장은 여기서 돌리지 않는다 — 이어서 진행하는 차례가 곧 방장의 몫이다.
 *
 * 다음 차례로 방장을 돌려준다. 방장이 없거나 그 사이 멈췄으면 null.
 */
async function finishInterruptedTurns(
  room: RoomRow,
  active: PersistedActive[],
  loop: RoomLoopState,
): Promise<RoomParticipant | null> {
  const roster = listRoster(room);
  const host = roster.find((participant) => participant.isHost) ?? null;
  const interrupted = active
    .filter((entry) => entry.participantId !== host?.participantId)
    .map((entry) => ({ participant: roster.find((candidate) => candidate.participantId === entry.participantId), readOnly: entry.readOnly }))
    .filter((entry): entry is { participant: RoomParticipant; readOnly: boolean } => Boolean(entry.participant));
  if (interrupted.length > 0) {
    loop.turnCount += 1;
    loop.phase = 'working';
    broadcastState(room);
    await Promise.all(interrupted.map(({ participant, readOnly }) => runParticipantTurn(room, participant, loop, {
      mode: { kind: 'continue' },
      readOnly,
      turnKind: 'reply',
      readAssignments: false,
      dropPass: true,
    })));
    broadcastState(room);
  }
  if (loop.halted || loop.pendingUserMessage) {
    return null;
  }
  return host;
}

/**
 * 함께 불린 참가자들이 동시에 답한다. 모두 읽기 전용이다 — 같은 폴더를 여럿이
 * 동시에 고치면 서로 덮어쓴다. 고칠 일이면 분담(`[작업 @이름 수정]`)으로 한 명에게
 * 맡긴다.
 *
 * `caller` 가 없으면 사용자가 부른 것이다.
 */
async function runGroupCall(
  room: RoomRow,
  caller: RoomParticipant | null,
  called: RoomParticipant[],
  loop: RoomLoopState,
): Promise<void> {
  loop.phase = 'working';
  await Promise.all(called.map((participant) => runParticipantTurn(room, participant, loop, {
    mode: {
      kind: 'called',
      byName: caller?.displayName ?? null,
      withNames: called
        .filter((other) => other.participantId !== participant.participantId)
        .map((other) => other.displayName),
    },
    readOnly: true,
    turnKind: 'reply',
    readAssignments: false,
    dropPass: false,
  })));
}

/**
 * 방금 올라온 답에 나머지 참가자가 동시에 짧게 의견을 낸다. 모두 읽기 전용이다.
 *
 * 의견에 적힌 넘김 표시는 돌려준다. 예전에는 그 값을 아무도 읽지 않으면서
 * 타임라인에는 "○○ 에게 넘김" 이라고 그려 두었다 — 화면은 다음 차례를
 * 약속하는데 실제로는 아무 일도 일어나지 않아, 밖에서는 넘기려다 실패한
 * 것처럼 보였다.
 *
 * 여럿이 동시에 말하므로 지목이 엇갈릴 수 있다. 모두 같은 사람을 가리킬 때만
 * 따른다. 서로 다른 사람을 부르는 것은 방 전체의 뜻이 아니라 각자의 의견이고,
 * 그중 하나를 고를 근거가 없다.
 */
async function runCommentRound(
  room: RoomRow,
  speaker: RoomParticipant,
  loop: RoomLoopState,
): Promise<RoomParticipant | null> {
  const others = loadParticipants(room).filter((participant) => participant.participantId !== speaker.participantId);
  if (others.length === 0) return null;
  loop.phase = 'discussing';
  const results = await Promise.all(others.map((participant) => runParticipantTurn(room, participant, loop, {
    mode: { kind: 'comment', onName: speaker.displayName },
    readOnly: true,
    turnKind: 'comment',
    readAssignments: false,
    dropPass: true,
  })));

  // 타임라인에 남지 않은 의견(보탤 말 없이 끝난 차례)은 넘김도 뜻하지 않는다.
  const mentioned = results
    .filter((result) => result.message !== null)
    .map((result) => result.handoff)
    .filter((handoff): handoff is { kind: 'mention'; participantId: string } => handoff.kind === 'mention')
    .map((handoff) => handoff.participantId);

  if (mentioned.length === 0 || new Set(mentioned).size > 1) {
    return null;
  }

  // 직전 화자를 다시 부르는 것이야말로 흔한 경우다 — 반대 의견은 방금 말한
  // 사람에게 가기 마련이다. 의견을 쓴 사람이 자기를 부르는 일은 `parseHandoff`
  // 가 이미 걸러 둔다.
  return listRoster(room).find((participant) => participant.participantId === mentioned[0]) ?? null;
}

/**
 * 곁가지 차례의 넘김을 따라간다. 원래 라운드와 같은 규칙이되 의견 차례와 순서대로
 * 돌리기는 하지 않는다 — 그건 원래 라운드가 쥔 흐름이다.
 *
 * - 방장 주도: 방장이 부른 참가자가 답하고, 그 답은 방장에게 돌아간다. 방장이
 *   부르지 않은 참가자는 방장을 부를 때만 넘어간다.
 * - 그 밖: `@이름` 하나는 그 참가자에게, 여럿은 동시에 부른 뒤 부른 쪽이 정리한다.
 *
 * 부른 참가자가 원래 라운드에서 일하는 중이면 그 차례가 끝나기를 기다린다.
 * 자동 턴 한도와 정지는 원래 라운드와 똑같이 지킨다.
 */
async function followSideHandoffs(
  roomId: string,
  first: RoomParticipant,
  firstResult: TurnResult,
  loop: RoomLoopState,
  initialCalledByHost = false,
): Promise<void> {
  let speaker = first;
  let result = firstResult;
  let calledByHost = initialCalledByHost;
  // 새 사용자 글이 와도 멈추지 않는다. 그 글은 원래 라운드가 받고, 이미 부른
  // 참가자의 일은 끝까지 간다 — 멈추면 부른 참가자가 시작조차 하지 않는다.
  while (!loop.halted) {
    if (!result.message || result.message.status !== 'complete') return;
    const room = roomsDb.getRoom(roomId);
    if (!room || loop.turnCount >= room.max_auto_turns) return;
    const roster = listRoster(room);
    const hostLed = room.host_led !== 0;
    const host = roster.find((participant) => participant.isHost);
    const handoff = result.handoff;

    if (handoff.kind === 'group' && (!hostLed || speaker.isHost)) {
      const called = handoff.participantIds
        .map((participantId) => roster.find((participant) => participant.participantId === participantId))
        .filter((participant): participant is RoomParticipant => Boolean(participant));
      loop.turnCount += 1;
      broadcastState(room);
      await runGroupCall(room, speaker, called, loop);
      broadcastState(room);
      if (loop.halted || loop.turnCount >= room.max_auto_turns) return;
      loop.turnCount += 1;
      broadcastState(room);
      result = await runParticipantTurn(room, speaker, loop, {
        mode: { kind: 'summary' },
        readOnly: false,
        turnKind: 'summary',
        readAssignments: false,
        dropPass: false,
      });
      calledByHost = false;
      continue;
    }

    let next: RoomParticipant | null = null;
    if (hostLed && host) {
      if (speaker.isHost) {
        if (handoff.kind !== 'mention') return;
        next = roster.find((participant) => participant.participantId === handoff.participantId) ?? null;
        calledByHost = true;
      } else if (calledByHost || (handoff.kind === 'mention' && handoff.participantId === host.participantId)) {
        // 방장이 부른 참가자의 답은 넘김 표시와 상관없이 방장에게 돌아간다.
        next = host;
        calledByHost = false;
      }
    } else if (handoff.kind === 'mention') {
      next = roster.find((participant) => participant.participantId === handoff.participantId) ?? null;
    }
    if (!next) return;

    loop.turnCount += 1;
    broadcastState(room);
    result = await runParticipantTurn(room, next, loop, {
      mode: { kind: 'turn' },
      readOnly: false,
      turnKind: 'reply',
      readAssignments: false,
      dropPass: false,
    });
    speaker = next;
  }
}

/**
 * 라운드 밖에서 생긴 흐름(백그라운드 보고, 끼어든 사용자 글에 밀린 부르기)을
 * 돌린다. 라운드가 도는 중이면 곁가지 차례로 붙이고, 쉬는 중이면 그 흐름만으로
 * 라운드를 하나 연다 — 그래야 정지·상태 표시·라운드 마무리가 똑같이 적용된다.
 */
function runAside(roomId: string, loop: RoomLoopState, work: () => Promise<void>): void {
  const room = roomsDb.getRoom(roomId);
  if (!room) return;
  if (loop.running) {
    const task: Promise<void> = work()
      .catch((error: unknown) => {
        console.error('[Rooms] 곁가지 흐름이 실패했습니다', { roomId, error: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        loop.sideTurns.delete(task);
        broadcastState(room);
      });
    loop.sideTurns.add(task);
    return;
  }
  loop.running = true;
  loop.inRound = true;
  loop.halted = false;
  loop.turnCount = 0;
  broadcastState(room);
  void (async () => {
    try {
      await work();
    } catch (error) {
      console.error('[Rooms] 곁가지 흐름이 실패했습니다', { roomId, error: error instanceof Error ? error.message : String(error) });
    } finally {
      await finishRound(roomId, loop);
    }
  })();
}

/**
 * 백그라운드 작업이 차례 뒤에 보고하러 왔다. 그 세션의 후속 답을 이 참가자의
 * 답으로 룸에 올리고, 넘김을 따라간다. 방장 주도에서 방장 아닌 참가자의 보고는
 * 방장에게 돌아간다 — 그 일은 방장이 맡긴 것이다.
 */
async function pickUpBackgroundReport(sessionId: string): Promise<void> {
  const since = backgroundWaits.get(sessionId);
  if (since === undefined || !runtime) return;
  const row = roomsDb.getParticipantBySession(sessionId);
  const room = row ? roomsDb.getRoom(row.room_id) : null;
  if (!row || !room) {
    backgroundWaits.delete(sessionId);
    return;
  }
  const loop = getLoop(room.room_id);
  // 그 사이 룸이 이 세션에 새 차례를 줬다. 그 차례가 답을 거둔다.
  if (loop.active.has(row.participant_id)) return;

  let texts: string[] = [];
  try {
    const history = await sessionsService.fetchHistory(sessionId, { limit: 60 });
    texts = history.messages
      .filter((message) => message.kind === 'text' && message.role === 'assistant' && !message.isCompactSummary && message.content?.trim())
      .filter((message) => {
        const at = Date.parse(message.timestamp);
        return Number.isFinite(at) && at > since;
      })
      .map((message) => message.content!.trim());
  } catch (error) {
    console.warn('[Rooms] 백그라운드 보고를 읽지 못했습니다', { roomId: room.room_id, sessionId, error: error instanceof Error ? error.message : String(error) });
    return;
  }
  if (texts.length === 0) return;
  // 보고가 또 백그라운드 작업을 걸었을 수 있다. 다음 보고는 지금 뒤의 것만 옮긴다.
  backgroundWaits.set(sessionId, Date.now());

  const me = toRoomParticipant(row, room);
  const all = texts.join('\n\n');
  const last = texts.at(-1) ?? '';
  const handoff = parseHandoff(last, listRoster(room), me.participantId);
  const inserted = roomsDb.insertMessage({
    roomId: room.room_id,
    speaker: me.participantId,
    text: `[백그라운드 작업 보고]\n\n${all}`,
    status: 'complete',
    sessionId,
    finalText: last || null,
    handoff: serializeHandoff(handoff.kind === 'none' ? null : handoff),
    turnKind: 'reply',
    task: null,
  });
  const message = toRoomMessage(inserted);
  broadcastRoomFrame({ kind: 'room_message', roomId: room.room_id, message });
  scheduleFollowUps(room, me, loop, all);
  console.log('[Rooms] 백그라운드 작업 보고를 룸에 올렸습니다', { roomId: room.room_id, participantId: me.participantId });

  const calledByHost = room.host_led !== 0 && !me.isHost;
  runAside(room.room_id, loop, () => followSideHandoffs(room.room_id, me, { message, handoff, assignments: [] }, loop, calledByHost));
}

/** 라운드를 닫는다. 남은 곁가지 차례를 기다리고, 상태를 지우고, 기다리던 글이 있으면 다시 돈다. */
async function finishRound(roomId: string, loop: RoomLoopState): Promise<void> {
  // 사용자 글을 바로 받아 돌던 차례가 남아 있으면 끝날 때까지 라운드를 닫지 않는다.
  while (loop.sideTurns.size > 0) {
    await Promise.allSettled([...loop.sideTurns]);
  }
  loop.running = false;
  loop.mainSpeakerId = null;
  loop.active.clear();
  loop.readOnlyActive.clear();
  loop.phase = 'idle';
  // 라운드가 끝났다. 서버가 내려가며 끊긴 것이면 상태를 남겨 다시 뜰 때 이어 간다.
  loop.inRound = false;
  if (!isShuttingDown()) {
    try {
      roomsDb.setLoopState(roomId, null);
    } catch (error) {
      console.error('[Rooms] Failed to clear the round state', { roomId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // 불려 와 일하던 멤버는 라운드가 어떻게 끝났든 대기로 돌아간다.
  returnSummonedToStandby(roomId);
  const room = roomsDb.getRoom(roomId);
  if (room) {
    broadcastState(room);
  }
  // 마지막 차례가 끝나는 순간 들어온 글이 있으면 다시 돈다 — 그러면 아직
  // "완전히 끝난" 게 아니라서 여기서는 알리지 않는다. 다음에 멈출 때 한 번만.
  if (loop.pendingUserMessage && !loop.halted && room) {
    void runLoop(roomId);
  } else {
    notifyTelegramRoundFinished(roomId);
  }
}

/**
 * 라운드가 도는 중에 쉬고 있는 참가자가 사용자 글을 바로 받는 차례. 일하던
 * 참가자와 동시에 돈다. 한 명이면 평소처럼(파일도 고칠 수 있게), 여럿을 함께
 * 불렀으면 함께 부르기처럼 읽기 전용으로 답한다.
 *
 * 한 명이 받은 답의 넘김 표시는 따라간다(`followSideHandoffs`). 방장이 곁가지로
 * 글을 받아 다른 참가자를 부르는 일이 흔한데, 그 넘김을 버리면 타임라인에는
 * "○○ 에게 넘김" 이 적혀 있는데 아무도 움직이지 않는다. 여럿을 함께 부른 답은
 * 원래 라운드처럼 거기서 끝낸다.
 */
function startSideTurn(room: RoomRow, targets: RoomParticipant[], loop: RoomLoopState): void {
  const task: Promise<void> = (async () => {
    loop.turnCount += 1;
    broadcastState(room);
    if (targets.length > 1) {
      await runGroupCall(room, null, targets, loop);
      return;
    }
    const result = await runParticipantTurn(room, targets[0], loop, {
      mode: { kind: 'turn' },
      readOnly: false,
      turnKind: 'reply',
      readAssignments: false,
      dropPass: false,
    });
    await followSideHandoffs(room.room_id, targets[0], result, loop);
  })()
    .catch((error: unknown) => {
      console.error('[Rooms] 사용자 글을 바로 받는 차례가 실패했습니다', {
        roomId: room.room_id,
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      loop.sideTurns.delete(task);
      broadcastState(room);
    });
  loop.sideTurns.add(task);
}

/**
 * 사용자 메시지 하나로 시작해, 참가자들이 넘김 표시대로 차례를 주고받는다.
 * 분담이 켜져 있으면 답이 맡긴 일을 동시에 돌리고 맡긴 참가자가 정리하며,
 * 의견이 켜져 있으면 답마다 나머지가 의견을 낸다.
 *
 * 넘기는 상대는 명단에서 기다리는 멤버일 수도 있다. 그러면 그 자리에서 들어와
 * 답하고, 라운드가 끝나면 다시 대기로 돌아간다.
 *
 * 끝나는 경우: `[DONE]`, 다른 참가자 모두가 연달아 `[PASS]`, 자동 턴 한도,
 * 정지, 실행 실패. 실패에서 멈추는 이유는 다음 참가자가 실패한 답을 받아
 * 엉뚱하게 이어가기 쉬워서다 — 사용자가 보고 다시 시키는 편이 낫다.
 * 자동 턴은 차례 하나, 분담 한 번, 동시 호출 한 번(동시에 몇 명이 일하든)을
 * 각각 하나로 센다.
 */
async function runLoop(roomId: string): Promise<void> {
  const loop = getLoop(roomId);
  loop.running = true;
  loop.inRound = true;

  try {
    let next: RoomParticipant | null = null;
    // 다음 차례가 무엇인지: 사용자 글에 대한 첫 답, 보통의 차례, 맡긴 일의 정리.
    let nextKind: 'opening' | 'turn' | 'summary' = 'turn';
    let consecutivePasses = 0;
    // 의견에서 나온 지목을 방금 따랐는지. 되받은 차례의 의견까지 따르면 둘이
    // 서로를 부르며 턴 상한까지 돈다.
    let followedCommentHandoff = false;
    // 방장 주도에서 지금 차례를 방장이 불렀는지. 그렇다면 답은 방장에게 돌아간다.
    let calledByHost = false;
    // 이번 차례가 서버 재시작으로 끊긴 라운드를 이어 받는 방장 차례인지.
    let resumingHost = false;

    /**
     * 차례 돌리기가 왜 끝났는지 남긴다.
     *
     * 루프는 여러 이유로 조용히 빠져나간다. 밖에서 보이는 것은 "대기 중" 하나뿐
     * 이라, 시킨 만큼 돌지 않았을 때 무엇이 멈춰 세웠는지 알 길이 없었다.
     */
    const logStop = (reason: string, detail: Record<string, unknown> = {}): void => {
      console.log('[Rooms] 차례 돌리기를 멈춥니다', {
        roomId,
        reason,
        turnCount: loop.turnCount,
        ...detail,
      });
    };

    // 서버가 다시 뜬 뒤 이어 가는 라운드. 끊긴 참가자들이 하던 일을 먼저
    // 마무리하고, 방장이 기록을 보고 이어서 진행한다.
    if (loop.resume) {
      const plan = loop.resume;
      loop.resume = null;
      const room = roomsDb.getRoom(roomId);
      if (room) {
        next = await finishInterruptedTurns(room, plan.active, loop);
        nextKind = 'turn';
        resumingHost = next !== null;
      }
    }

    while (!loop.halted) {
      const room = roomsDb.getRoom(roomId);
      if (!room) {
        break;
      }
      const participants = loadParticipants(room);

      if (loop.pendingUserMessage) {
        // 사용자의 새 글이 이어지던 흐름보다 우선한다. 한도도 새로 센다.
        loop.pendingUserMessage = false;
        loop.pendingMessageIds = [];
        loop.turnCount = 0;
        // 새 라운드다. 지난 라운드를 몇 번 이어 갔는지는 상관없다.
        loop.resumeCount = 0;
        resumingHost = false;
        consecutivePasses = 0;
        // 사용자가 명단 멤버를 바로 부를 수 있다. 그러면 그 멤버가 들어와 답한다.
        const called = pickSpeakersForUserMessage(latestUserMessageText(roomId), listRoster(room));
        nextKind = 'opening';
        calledByHost = false;
        if (called.length > 1) {
          // 여럿을 함께 불렀으면 모두 동시에 답하고 라운드는 거기서 끝난다.
          // 답을 받아 다음을 정하는 건 부른 사용자다.
          loop.turnCount += 1;
          broadcastState(room);
          await runGroupCall(room, null, called, loop);
          broadcastState(room);
          if (loop.halted) {
            break;
          }
          if (loop.pendingUserMessage) {
            continue;
          }
          logStop('group-called-by-user', { participants: called.map((participant) => participant.participantId) });
          break;
        }
        next = called[0] ?? null;
      }

      if (!next || loop.turnCount >= room.max_auto_turns) {
        logStop(next ? 'turn-cap' : 'no-next-speaker', { maxAutoTurns: room.max_auto_turns });
        break;
      }

      const speaker: RoomParticipant | undefined = listRoster(room)
        .find((participant) => participant.participantId === next!.participantId);
      if (!speaker) {
        logStop('speaker-not-in-roster', { participantId: next.participantId });
        break;
      }

      const hostLed = room.host_led !== 0;
      const host = hostLed ? listRoster(room).find((participant) => participant.isHost) : undefined;
      // 방장 주도에서는 일을 나눠 맡기는 것도 "부르기" 라 방장만 한다.
      const splitting = canSplitWork(room, participants) && (!hostLed || speaker.isHost);
      loop.phase = nextKind === 'summary' ? 'summarizing' : 'turn';
      // 차례를 시작할 때 센다. 끝나고 세면 화면의 "턴 n/N" 이 한 박자 늦어,
      // 첫 차례가 도는 내내 0 으로 남는다 — 지금 몇 번째인지 읽으려는 사람에게
      // 한 칸씩 어긋난 숫자를 보여 주는 셈이다. 상한 판정은 바로 위에서 이미
      // 끝났으므로, 여기서 세어도 도는 횟수는 달라지지 않는다.
      loop.turnCount += 1;
      broadcastState(room);
      const mode: RoomTurnMode = resumingHost
        ? { kind: 'resumed' }
        : nextKind === 'summary'
          ? { kind: 'summary' }
          : nextKind === 'opening' && splitting ? { kind: 'plan' } : { kind: 'turn' };
      resumingHost = false;
      loop.mainSpeakerId = speaker.participantId;
      const { message, handoff, assignments } = await runParticipantTurn(room, speaker, loop, {
        mode,
        readOnly: false,
        turnKind: nextKind === 'summary' ? 'summary' : 'reply',
        // 부르기(`@이름 할 일`)는 어느 모드에서나 읽는다. 분담 모드면 동시에, 아니면
        // 차례로 돈다. 방장 주도에서 부르기는 방장만 한다.
        readAssignments: !hostLed || speaker.isHost,
        dropPass: false,
      });
      loop.mainSpeakerId = null;
      broadcastState(room);

      if (loop.halted) {
        break;
      }
      if (loop.pendingUserMessage) {
        // 사용자 글이 끼어들어 흐름이 그 글로 넘어간다. 그래도 이 답이 이미 누군가를
        // 불렀다면 그 부르기는 살린다 — 버리면 타임라인엔 "넘김" 이 적혔는데 부른
        // 참가자는 시작조차 하지 않는다. 부른 일은 곁가지로 끝까지 간다.
        const explicitCall = handoff.kind === 'mention' || handoff.kind === 'group';
        if (message?.status === 'complete' && explicitCall && (!hostLed || speaker.isHost)) {
          const carried: TurnResult = { message, handoff, assignments: [] };
          runAside(roomId, loop, () => followSideHandoffs(roomId, speaker, carried, loop));
        }
        continue;
      }
      if (!message || message.status !== 'complete') {
        logStop('turn-not-complete', {
          participantId: speaker.participantId,
          status: message?.status ?? 'no-message',
        });
        break;
      }

      if (assignments.length > 0) {
        if (loop.turnCount >= room.max_auto_turns) {
          break;
        }
        loop.turnCount += 1;
        broadcastState(room);
        await runAssignments(room, speaker, assignments, loop, !splitting);
        broadcastState(room);
        if (loop.halted) {
          break;
        }
        if (loop.pendingUserMessage) {
          continue;
        }
        // 결과는 맡긴 참가자가 모아 정리한다.
        consecutivePasses = 0;
        next = speaker;
        nextKind = 'summary';
        continue;
      }

      // 이름만 여럿 적어 함께 불렀다. 모두 동시에 답하고 부른 참가자가 모아
      // 정리한다. 방장 주도에서 부르기는 방장만 한다.
      if (handoff.kind === 'group' && (!hostLed || speaker.isHost)) {
        if (loop.turnCount >= room.max_auto_turns) {
          logStop('turn-cap', { maxAutoTurns: room.max_auto_turns });
          break;
        }
        const roster = listRoster(room);
        const called = handoff.participantIds
          .map((participantId) => roster.find((participant) => participant.participantId === participantId))
          .filter((participant): participant is RoomParticipant => Boolean(participant));
        loop.turnCount += 1;
        broadcastState(room);
        await runGroupCall(room, speaker, called, loop);
        broadcastState(room);
        if (loop.halted) {
          break;
        }
        if (loop.pendingUserMessage) {
          continue;
        }
        consecutivePasses = 0;
        followedCommentHandoff = false;
        calledByHost = false;
        next = speaker;
        nextKind = 'summary';
        continue;
      }

      if (hostLed && host) {
        // 방장 주도: 방장이 부른 사람만 답하고, 그 답은 방장에게 돌아간다. 의견
        // 차례도, 순서대로 돌리기도 없다 — 부르지 않은 참가자가 끼어들던 길이 그것이다.
        nextKind = 'turn';
        consecutivePasses = 0;
        if (speaker.isHost) {
          if (handoff.kind !== 'mention') {
            logStop(handoff.kind === 'done' ? 'handoff-done' : 'host-did-not-call', { participantId: speaker.participantId });
            break;
          }
          next = listRoster(room).find((participant) => participant.participantId === handoff.participantId) ?? null;
          calledByHost = true;
          continue;
        }
        // 방장이 부른 참가자는 결과를 방장에게 돌려준다. 사용자가 직접 부른
        // 참가자는 방장을 부를 때만 넘어간다.
        if (calledByHost || (handoff.kind === 'mention' && handoff.participantId === host.participantId)) {
          next = host;
          calledByHost = false;
          continue;
        }
        logStop('called-by-user', { participantId: speaker.participantId });
        break;
      }

      let commentTarget: RoomParticipant | null = null;
      if (room.discussion !== 0 && participants.length > 1 && handoff.kind !== 'pass') {
        commentTarget = await runCommentRound(room, speaker, loop);
        broadcastState(room);
        if (loop.halted) {
          break;
        }
        if (loop.pendingUserMessage) {
          continue;
        }
      }

      nextKind = 'turn';

      // 의견이 한 사람을 가리켰으면 그쪽으로 넘긴다. 화자가 이야기를 맺으려
      // 했더라도 반대 의견에는 한 번 답하게 하는 것이다 — 타임라인에 "○○ 에게
      // 넘김" 이라고 적어 두고 아무 일도 하지 않던 자리다.
      //
      // 되받은 차례의 의견은 따르지 않는다. 그래야 둘이 서로를 부르며 턴
      // 상한까지 도는 일이 없다.
      if (commentTarget && !followedCommentHandoff) {
        followedCommentHandoff = true;
        consecutivePasses = 0;
        next = commentTarget;
        continue;
      }
      followedCommentHandoff = false;

      if (handoff.kind === 'done') {
        logStop('handoff-done', { participantId: speaker.participantId });
        break;
      }
      if (handoff.kind === 'mention') {
        consecutivePasses = 0;
        // 명단에서 기다리던 멤버를 불렀을 수 있다.
        next = listRoster(room).find((participant) => participant.participantId === handoff.participantId) ?? null;
        continue;
      }
      if (handoff.kind === 'pass') {
        consecutivePasses += 1;
        if (consecutivePasses >= participants.length - 1) {
          logStop('everyone-passed', { consecutivePasses, participants: participants.length });
          break;
        }
      } else {
        consecutivePasses = 0;
      }
      next = nextParticipantAfter(participants, speaker.participantId);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[Rooms] Room loop failed', { roomId, error: message });
  } finally {
    await finishRound(roomId, loop);
  }
}

/**
 * 지금 일하는 참가자 모두의 실행을 끊는다. 런타임은 끊긴 실행에 `complete` 를
 * 내지 않으므로 여기서 대신 낸다. `markInterrupted` 면 그 답들을 중단으로 남긴다.
 */
async function abortActiveRuns(loop: RoomLoopState, markInterrupted: boolean): Promise<void> {
  await Promise.all([...loop.active.values()].map((sessionId) => abortSessionRun(loop, sessionId, markInterrupted)));
}

/** 일하는 세션 하나의 실행을 끊고, 루프가 그 차례를 더 기다리지 않게 한다. */
async function abortSessionRun(loop: RoomLoopState, sessionId: string, markInterrupted: boolean): Promise<void> {
  // 이미 끊는 중인 세션이다(사용자 글이 자동으로 끊은 뒤 끼어들기를 또 누른 경우).
  if (markInterrupted && loop.interruptedSessions.has(sessionId)) return;
  if (markInterrupted) loop.interruptedSessions.add(sessionId);
  // 실행 기록부가 "실행 중" 이라고 할 때만 끊던 것을, 기록부와 상관없이 끊는다.
  // 기록부가 먼저 끝났다고 적었는데 프로바이더 실행은 매달려 있는 경우가 있었고,
  // 그때 끼어들기가 아무 일도 하지 않아 루프가 그 차례에 묶여 있었다.
  const run = chatRunRegistry.getRun(sessionId);
  const provider = run?.provider ?? sessionsDb.getSessionById(sessionId)?.provider;
  if (runtime && provider) {
    try {
      // `chat.abort` 와 같은 모양이다.
      const aborted = await runtime.abort(provider as LLMProvider, sessionId);
      if (run && run.status === 'running') {
        chatRunRegistry.completeRun(sessionId, { exitCode: aborted ? 0 : 1, aborted: true });
      }
    } catch (error) {
      console.warn('[Rooms] 실행을 끊지 못했습니다. 루프는 그대로 놓습니다', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // 실행이 끊겼든 아니든 루프는 이 차례를 기다리지 않는다.
  loop.releaseWaiters.get(sessionId)?.();
}

/**
 * 방장이 답에 적은 `[중지 @이름]` 대로 그 참가자가 하던 일을 끊는다.
 *
 * 사용자가 "그거 하지 마" 라고 하면 글은 방장이 받는데, 방장에게는 다른 참가자의
 * 실행을 멈출 길이 없었다. 방장은 "하지 않겠습니다" 라고 답했지만 맡은 참가자는
 * 그대로 일했다. 끊긴 차례는 중단으로 남는다.
 */
function stopParticipantsByHost(room: RoomRow, me: RoomParticipant, loop: RoomLoopState, text: string): void {
  if (!me.isHost) return;
  const names = parseStopRequests(text);
  if (names.length === 0) return;
  const roster = listRoster(room);
  for (const name of names) {
    const target = roster.find((participant) => participant.displayName.toLowerCase() === name.toLowerCase());
    const sessionId = target ? loop.active.get(target.participantId) : undefined;
    if (!target || !sessionId || target.participantId === me.participantId) {
      console.log('[Rooms] 중지할 참가자가 일하고 있지 않습니다', { roomId: room.room_id, name });
      continue;
    }
    console.log('[Rooms] 방장이 참가자의 일을 멈춥니다', { roomId: room.room_id, participantId: target.participantId });
    void abortSessionRun(loop, sessionId, true);
  }
}

/**
 * 호스트 세션에서 명령 하나를 그대로 돌린다. 룸 안내문으로 감싸면 `/compact`
 * 같은 명령이 명령으로 읽히지 않으므로 사용자가 쓴 그대로 보낸다. 답은
 * 타임라인에 호스트 발언으로 남고, 다른 참가자에게 넘기지 않는다.
 */
async function runHostCommand(roomId: string, commandMessageId: number, content: string, attachments: RoomAttachment[]): Promise<void> {
  const loop = getLoop(roomId);
  loop.running = true;
  loop.phase = 'turn';
  try {
    const room = roomsDb.getRoom(roomId);
    const found = room ? loadParticipants(room).find((participant) => participant.isOrigin) : undefined;
    // 호스트는 룸이 되기 전의 원래 대화라 세션이 반드시 있다.
    if (!room || !found?.sessionId) {
      return;
    }
    const host: SpeakingParticipant = { ...found, sessionId: found.sessionId };
    const lastSeenBefore = roomsDb.listParticipants(roomId).find((row) => row.participant_id === host.participantId)?.last_seen_message_id ?? 0;
    // 명령 앞에 호스트가 아직 못 본 다른 글이 없으면, 명령과 그 답까지 읽은 것으로 친다.
    // 남아 있으면 그대로 두어 다음 차례에 함께 받게 한다.
    const unreadBefore = roomsDb.listMessagesAfter(roomId, lastSeenBefore).filter((row) => row.id < commandMessageId);

    const result = await runTurnInSession(room, host, loop, content, attachments, false);
    const { message } = recordTurnReply(room, host, loop, result, { turnKind: 'reply', readAssignments: false, dropPass: false });
    if (message && unreadBefore.length === 0) {
      roomsDb.markParticipantSeen(host.participantId, message.id);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[Rooms] Host command failed', { roomId, error: message });
  } finally {
    loop.running = false;
    loop.active.clear();
    loop.readOnlyActive.clear();
    loop.phase = 'idle';
    const room = roomsDb.getRoom(roomId);
    if (room) {
      broadcastState(room);
    }
    // 명령이 도는 동안 보낸 글은 여기서 이어받는다.
    if (loop.pendingUserMessage && !loop.halted && room) {
      void runLoop(roomId);
    }
  }
}

/**
 * 참가자 세션들의 대화를 각자 줄인다.
 *
 * 룸은 한 요청에 여러 세션이 함께 답하므로 토큰이 사람 수만큼 빨리 쌓인다.
 * 각 세션에 `/compact` 를 그대로 보내면 프로바이더가 자기 방식으로 지난
 * 대화를 요약해 맥락을 줄인다 — 룸 타임라인은 DB 에 그대로 있으므로 오간
 * 말이 사라지지는 않는다.
 *
 * 답은 타임라인에 올리지 않는다. 압축 결과는 그 세션의 살림이지 룸에서 오간
 * 이야기가 아니다.
 */
async function runCompaction(roomId: string, participants: SpeakingParticipant[]): Promise<void> {
  const loop = getLoop(roomId);
  loop.running = true;
  loop.phase = 'working';
  try {
    const room = roomsDb.getRoom(roomId);
    if (!room) {
      return;
    }
    broadcastState(room);
    await Promise.all(participants.map(async (participant) => {
      try {
        await runTurnInSession(room, participant, loop, COMPACT_COMMAND, [], false);
      } catch (error) {
        // 한 세션이 줄이지 못해도 나머지는 줄인다.
        const message = error instanceof Error ? error.message : String(error);
        console.error('[Rooms] Compaction failed', { roomId, participant: participant.displayName, error: message });
      } finally {
        finishActiveTurn(room, participant, loop);
      }
    }));
  } finally {
    loop.running = false;
    loop.active.clear();
    loop.readOnlyActive.clear();
    loop.phase = 'idle';
    const room = roomsDb.getRoom(roomId);
    if (room) {
      broadcastState(room);
      // 토큰 표시가 줄어든 값으로 다시 읽히게 한다.
      broadcastRoomFrame({ kind: 'room_updated', roomId });
    }
  }
}

/**
 * 라운드가 도는 중에 쉬는 참가자들만 대화를 줄인다.
 *
 * 루프와 일하는 참가자 목록은 건드리지 않는다 — 라운드는 그대로 돌고, 줄이는
 * 참가자는 `compacting` 에만 오른다. 그사이 이 참가자가 불리면 그 차례는 압축이
 * 끝난 뒤에 시작한다.
 */
function startIdleCompaction(room: RoomRow, participants: SpeakingParticipant[]): void {
  const loop = getLoop(room.room_id);
  for (const participant of participants) {
    const task = (async () => {
      try {
        if (!runtime) {
          throw new Error('Room engine is not initialized.');
        }
        const session = sessionsDb.getSessionById(participant.sessionId);
        const result = await runDetachedChatTurn(
          {
            sessionId: participant.sessionId,
            userId: loop.userId,
            content: COMPACT_COMMAND,
            options: {
              ...(session?.model || participant.model ? { model: session?.model || participant.model } : {}),
              ...(session?.claude_account_id || participant.claudeAccountId
                ? { claudeAccountId: session?.claude_account_id || participant.claudeAccountId }
                : {}),
            },
            owner: 'room',
          },
          { runtime, isSessionHandedToTelegram },
        );
        if (result.error) {
          console.error('[Rooms] Compaction failed', { roomId: room.room_id, participant: participant.displayName, error: result.error });
        }
      } catch (error) {
        // 한 세션이 줄이지 못해도 나머지는 줄인다.
        const message = error instanceof Error ? error.message : String(error);
        console.error('[Rooms] Compaction failed', { roomId: room.room_id, participant: participant.displayName, error: message });
      } finally {
        loop.compacting.delete(participant.participantId);
        broadcastState(room);
        // 토큰 표시가 줄어든 값으로 다시 읽히게 한다.
        broadcastRoomFrame({ kind: 'room_updated', roomId: room.room_id });
      }
    })();
    loop.compacting.set(participant.participantId, task);
  }
  broadcastState(room);
}

/** Rooms 모듈 안에서 룸 서비스가 쓰는 턴 엔진. */
export const roomTurnEngine = {
  /**
   * `readTokenUsage` 는 테스트가 맥락 사용량을 가짜로 줄 때만 넘긴다. `stallCheckMs` 도
   * 테스트가 멈춘 실행 감시를 빨리 돌릴 때만 넘긴다.
   */
  initialize(
    gateway: ProviderRuntimeGateway,
    options: { readTokenUsage?: TokenUsageReader; stallCheckMs?: number } = {},
  ): void {
    runtime = gateway;
    closing = false;
    readTokenUsage = options.readTokenUsage ?? defaultTokenUsageReader;
    runStallCheckMs = options.stallCheckMs ?? DEFAULT_RUN_STALL_CHECK_MS;
    stopWatchingBackgroundWork?.();
    stopWatchingBackgroundWork = onBackgroundWorkCompleted(({ sessionId }: { sessionId: string | null }) => {
      if (!sessionId) return;
      // 런타임은 앱 세션 id 나 프로바이더 세션 id 중 하나를 준다.
      const appSessionId = backgroundWaits.has(sessionId)
        ? sessionId
        : sessionsDb.getSessionByProviderSessionId(sessionId)?.session_id ?? sessionId;
      void pickUpBackgroundReport(appSessionId);
    });
  },

  close(): void {
    closing = true;
    for (const loop of loops.values()) {
      loop.halted = true;
    }
    loops.clear();
    backgroundWaits.clear();
    stopWatchingBackgroundWork?.();
    stopWatchingBackgroundWork = null;
    runtime = null;
    readTokenUsage = defaultTokenUsageReader;
  },

  /**
   * 서버가 내려갈 때 차례가 돌고 있던 룸을 이어 간다. 이미 `maxResumes` 번
   * 이어 간 라운드면 더 하지 않고 상태를 지운다 — 이어 가다 또 끊기는 일이
   * 되풀이되지 않게.
   */
  resumeAfterRestart(roomId: string, options: { maxResumes: number }): 'resumed' | 'skipped' {
    const room = roomsDb.getRoom(roomId);
    const state = parsePersistedLoopState(room?.loop_state);
    const loop = getLoop(roomId);
    if (!room || !state || state.resumeCount >= options.maxResumes || loop.running) {
      roomsDb.setLoopState(roomId, null);
      return 'skipped';
    }
    loop.userId = state.userId;
    loop.turnCount = state.turnCount;
    loop.resumeCount = state.resumeCount + 1;
    loop.halted = false;
    loop.resume = { active: state.active };
    void runLoop(roomId);
    return 'resumed';
  },

  /** 끊긴 라운드를 이어 가지 않기로 했다. 상태만 지운다. */
  discardInterruptedRound(roomId: string): void {
    roomsDb.setLoopState(roomId, null);
  },

  /** 서버가 내려갈 때 차례가 돌고 있던 룸. */
  listInterruptedRooms(): string[] {
    return roomsDb.listRoomsWithLoopState().map((room) => room.room_id);
  },

  getState(roomId: string, maxAutoTurns: number): RoomRuntimeState {
    return readState(roomId, maxAutoTurns);
  },

  /**
   * 사용자 글을 올린다. 쉬고 있으면 바로 차례를 시작하고, 돌고 있으면 다음
   * 차례 경계에서 반영되도록 표시만 해 둔다.
   */
  postUserMessage(
    room: RoomRow,
    content: string,
    userId: string | number | null,
    options: {
      attachments?: RoomAttachment[];
      hostCommand?: boolean;
    } = {},
  ): { message: RoomMessage; state: RoomRuntimeState } {
    const loop = getLoop(room.room_id);
    const attachments = options.attachments ?? [];
    // 명령은 호스트 세션 하나를 쓰므로, 다른 차례나 압축과 겹치면 받지 않는다.
    if (options.hostCommand && (loop.running || loop.compacting.size > 0)) {
      throw new AppError('참가자가 일하는 중에는 명령을 실행할 수 없습니다. 끝나거나 정지한 뒤 다시 보내 주세요.', {
        code: 'ROOM_BUSY',
        statusCode: 409,
      });
    }
    const row = roomsDb.insertMessage({
      roomId: room.room_id,
      speaker: 'user',
      text: content,
      status: 'complete',
      sessionId: null,
      attachments: attachments.length ? JSON.stringify(attachments) : null,
    });
    const message = toRoomMessage(row);
    broadcastRoomFrame({ kind: 'room_message', roomId: room.room_id, message });

    loop.userId = userId;
    loop.halted = false;
    if (options.hostCommand) {
      void runHostCommand(room.room_id, message.id, content, attachments);
    } else {
      if (!loop.running) {
        loop.pendingUserMessage = true;
        void runLoop(room.room_id);
      } else {
        // 라운드가 도는 중이다. 일하는 참가자는 그대로 두고, 글을 받을 참가자(이름을
        // 부른 참가자, 없으면 방장) 중 쉬는 쪽은 그 자리에서 바로 받게 한다. 함께 불린
        // 참가자가 일하는 중이면 차례 잠금이 그 차례 뒤로 세운다. 받을 참가자가 모두
        // 일하는 중이면 한 세션에서 두 실행을 돌릴 수 없으므로 줄을 선다 — 급하면
        // "지금 끼어들기" 로 끊는다.
        const targets = pickSpeakersForUserMessage(content, listRoster(room));
        const anyFree = targets.some((target) => !loop.active.has(target.participantId));
        if (anyFree) {
          startSideTurn(room, targets, loop);
        } else {
          loop.pendingUserMessage = true;
          loop.pendingMessageIds.push(message.id);
        }
      }
    }
    broadcastState(room);
    return { message, state: readState(room.room_id, room.max_auto_turns) };
  },

  /**
   * 기다리던 사용자 글이 있을 때 지금 일하는 참가자들을 끊고 그 글로 넘어간다.
   * 정지와 달리 루프는 멈추지 않고, 끊긴 답은 중단으로 남는다.
   */
  /**
   * 참가자 세션들의 맥락을 줄인다. 답하는 중인 세션에 명령을 밀어 넣으면 그 답이
   * 엉키므로, 차례가 도는 중이면 쉬는 참가자만 먼저 줄이고 바로 돌아온다. 일하던
   * 참가자는 끝난 뒤 다시 누르면 된다.
   */
  async compact(room: RoomRow, participants: SpeakingParticipant[]): Promise<RoomRuntimeState> {
    const loop = getLoop(room.room_id);
    const idle = participants.filter((participant) => (
      !loop.active.has(participant.participantId) && !loop.compacting.has(participant.participantId)
    ));
    if (idle.length === 0) {
      throw new AppError('지금 줄일 수 있는 참가자가 없습니다. 모두 일하거나 이미 줄이는 중입니다.', {
        code: 'ROOM_BUSY',
        statusCode: 409,
      });
    }
    if (loop.running || loop.compacting.size > 0) {
      startIdleCompaction(room, idle);
    } else {
      await runCompaction(room.room_id, idle);
    }
    return readState(room.room_id, room.max_auto_turns);
  },

  async interrupt(room: RoomRow): Promise<RoomRuntimeState> {
    const loop = getLoop(room.room_id);
    if (loop.running && loop.pendingUserMessage && loop.active.size > 0) {
      await abortActiveRuns(loop, true);
    }
    broadcastState(room);
    return readState(room.room_id, room.max_auto_turns);
  },

  /**
   * 기다리는 사용자 글을 취소한다. 타임라인에서 지워 다음 차례의 참가자가 읽지 않게
   * 하고, 돌던 라운드는 하던 대로 이어 간다. 라운드가 이미 받아 간 글은 취소할 수 없다.
   */
  cancelPendingMessage(room: RoomRow, messageId: number): RoomRuntimeState {
    const loop = getLoop(room.room_id);
    if (!loop.pendingMessageIds.includes(messageId)) {
      throw new AppError('이미 참가자가 받은 글이라 취소할 수 없습니다.', {
        code: 'MESSAGE_NOT_PENDING',
        statusCode: 409,
      });
    }
    loop.pendingMessageIds = loop.pendingMessageIds.filter((id) => id !== messageId);
    loop.pendingUserMessage = loop.pendingMessageIds.length > 0;
    roomsDb.deleteMessage(room.room_id, messageId);
    broadcastRoomFrame({ kind: 'room_message_deleted', roomId: room.room_id, messageId });
    broadcastState(room);
    return readState(room.room_id, room.max_auto_turns);
  },

  /** 이 참가자가 지금 일하고 있는지. 퇴장은 일이 끝난 뒤에만 받는다. */
  isSpeaking(roomId: string, participantId: string): boolean {
    const loop = loops.get(roomId);
    return Boolean(loop?.running && loop.active.has(participantId));
  },

  /** 정지. 지금 일하는 참가자들의 실행을 끊고, 기다리던 글도 내려놓는다. */
  async stop(room: RoomRow): Promise<RoomRuntimeState> {
    const loop = getLoop(room.room_id);
    loop.halted = true;
    loop.pendingUserMessage = false;
    loop.pendingMessageIds = [];
    await abortActiveRuns(loop, false);
    broadcastState(room);
    return readState(room.room_id, room.max_auto_turns);
  },
};
