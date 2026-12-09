import path from 'node:path';

import { roomsDb, scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import type { ScheduledMessageRow } from '@/modules/database/index.js';
import { parseSignalLines } from '@/shared/schedule-time.js';

/**
 * 다른 대화로 보내는 신호.
 *
 * 한 대화의 AI 가 답에 `[신호 @대상] 할 일` 이나 `[예약 14:50 @대상] 할 일` 을
 * 남기면, 대상 대화 앞으로 예약을 건다. 같은 프로젝트든 다른 프로젝트든 된다.
 * 예약 저장소를 그대로 쓰므로 대상 대화의 예약 목록에 보이고, 재시작에도 남는다.
 *
 * 일반 예약과 다른 점은 받는 대화가 일하는 중일 때다. 사용자가 고른 예약은
 * 그 일을 끊고 들어가지만, 신호는 다른 대화가 보낸 것이라 끊지 않고 뒤에 선다.
 *
 * 룸 참가자의 세션은 대상이 되지 않는다. 룸은 방장(룸이 된 원래 대화)으로만
 * 받는다 — 그 앞으로 온 예약은 룸 메시지로 올라가 방장이 받는다.
 */

/** 신호가 신호를 부르며 이어질 수 있는 횟수. 두 대화가 서로를 끝없이 깨우는 일을 막는다. */
export const MAX_SIGNAL_HOPS = 5;

/** 받는 대화가 일하는 중이면 이만큼 뒤에 다시 본다. */
export const SIGNAL_BUSY_RETRY_MS = 30_000;

/** 예약 옵션에 실리는 신호 정보. */
export type SignalOptions = {
  fromSessionId: string;
  /** 몇 번째로 이어진 신호인지. 사람이 보낸 것과 답에서 처음 나온 것은 1. */
  hop: number;
  /** 사람이 화면에서 보냈는지. */
  byUser?: boolean;
};

export function readSignalOptions(options: unknown): SignalOptions | null {
  if (!options || typeof options !== 'object') return null;
  const signal = (options as Record<string, unknown>).signal;
  if (!signal || typeof signal !== 'object') return null;
  const record = signal as Record<string, unknown>;
  if (typeof record.fromSessionId !== 'string' || !record.fromSessionId) return null;
  const hop = Number(record.hop);
  return {
    fromSessionId: record.fromSessionId,
    hop: Number.isInteger(hop) && hop > 0 ? hop : 1,
    byUser: record.byUser === true,
  };
}

/** 대화의 짧은 번호. 뒤쪽을 쓴다 — Codex 의 id 는 앞쪽이 시각이라 비슷한 때 만든 대화끼리 겹친다. */
export function shortSessionId(sessionId: string): string {
  return sessionId.replace(/-/g, '').slice(-8).toLowerCase();
}

export type SignalTarget = {
  sessionId: string;
  shortId: string;
  title: string;
  projectName: string;
  projectPath: string;
  provider: string;
  /** 룸이 된 대화면 true. 신호는 룸 메시지로 올라가 방장이 받는다. */
  isRoom: boolean;
};

function projectNameOf(projectPath: string | null): string {
  return projectPath ? path.basename(projectPath.replace(/[\\/]+$/u, '')) : '';
}

/** 룸 참가자로만 들어 있는 세션인지. 룸이 된 원래 대화(방장)는 아니다. */
function isRoomParticipantOnly(sessionId: string): boolean {
  return Boolean(roomsDb.getParticipantBySession(sessionId)) && !roomsDb.getRoomByHostSession(sessionId);
}

/** 신호를 받을 수 있는 대화. 보관한 대화와 룸 참가자는 빠진다. */
export function listSignalTargets(): SignalTarget[] {
  return sessionsDb.getAllSessions()
    .filter((row) => !isRoomParticipantOnly(row.session_id))
    .map((row) => ({
      sessionId: row.session_id,
      shortId: shortSessionId(row.session_id),
      title: (row.custom_name ?? '').trim(),
      projectName: projectNameOf(row.project_path),
      projectPath: row.project_path ?? '',
      provider: row.provider,
      isRoom: Boolean(roomsDb.getRoomByHostSession(row.session_id)),
    }));
}

export type ResolvedSignalTarget =
  | { ok: true; target: SignalTarget }
  | { ok: false; reason: string };

/**
 * `@대상` 을 대화 하나로 찾는다.
 *
 * 받는 모양: 대화 id, `#짧은번호`, 대화 제목, `프로젝트폴더/제목`. 제목이 여럿과
 * 맞으면 보내는 대화와 같은 프로젝트의 것을 고르고, 그래도 여럿이면 찾지 못한
 * 것으로 본다 — 엉뚱한 대화를 깨우는 것보다 낫다.
 */
export function resolveSignalTarget(spec: string, fromSessionId: string | null): ResolvedSignalTarget {
  const wanted = spec.trim().replace(/^@/u, '').trim();
  if (!wanted) {
    return { ok: false, reason: '신호를 받을 대화를 적지 않았습니다.' };
  }
  const targets = listSignalTargets();

  const exact = targets.find((target) => target.sessionId === wanted);
  if (exact) return { ok: true, target: exact };

  const idLike = wanted.replace(/^#/u, '').replace(/-/g, '').toLowerCase();
  if (/^[0-9a-f]{6,}$/u.test(idLike)) {
    const byId = targets.filter((target) => {
      const compact = target.sessionId.replace(/-/g, '').toLowerCase();
      return compact.endsWith(idLike) || compact.startsWith(idLike);
    });
    if (byId.length === 1) return { ok: true, target: byId[0] };
    if (byId.length > 1) return { ok: false, reason: `"${wanted}" 에 맞는 대화가 ${byId.length}개라 어디로 보낼지 모릅니다.` };
  }
  if (wanted.startsWith('#')) {
    return { ok: false, reason: `"${wanted}" 번호의 대화를 찾지 못했습니다. 룸 참가자에게는 보낼 수 없습니다.` };
  }

  const lower = wanted.toLowerCase();
  let matches = targets.filter((target) => target.title && target.title.toLowerCase() === lower);
  if (matches.length === 0) {
    const slash = wanted.indexOf('/');
    if (slash > 0) {
      const project = wanted.slice(0, slash).trim().toLowerCase();
      const title = wanted.slice(slash + 1).trim().toLowerCase();
      matches = targets.filter((target) => target.projectName.toLowerCase() === project && target.title.toLowerCase() === title);
    }
  }
  // 자기 자신에게 보내는 신호는 그냥 예약이다. 이름이 같은 다른 대화가 있으면 그쪽을 뜻한다.
  if (matches.length > 1 && fromSessionId) {
    matches = matches.filter((target) => target.sessionId !== fromSessionId);
  }
  if (matches.length > 1 && fromSessionId) {
    const fromProject = sessionsDb.getSessionById(fromSessionId)?.project_path ?? null;
    const sameProject = matches.filter((target) => target.projectPath === fromProject);
    if (sameProject.length === 1) matches = sameProject;
  }
  if (matches.length === 1) return { ok: true, target: matches[0] };
  if (matches.length > 1) {
    const hints = matches.slice(0, 5).map((target) => `${target.projectName}/${target.title} #${target.shortId}`).join(', ');
    return { ok: false, reason: `"${wanted}" 이름의 대화가 여럿입니다(${hints}). "#번호" 로 골라 주세요.` };
  }
  return { ok: false, reason: `"${wanted}" 대화를 찾지 못했습니다. 룸 참가자에게는 보낼 수 없습니다.` };
}

/** 받는 대화에 실리는 글. 누가 보냈고 어떻게 답하는지를 앞에 붙인다. */
export function buildSignalContent(fromSessionId: string, task: string, byUser: boolean): string {
  const from = sessionsDb.getSessionById(fromSessionId);
  const title = (from?.custom_name ?? '').trim() || '(제목 없음)';
  const project = projectNameOf(from?.project_path ?? null);
  const who = byUser ? '사용자가 ' : '';
  // 룸에서 보낸 것이면 룸이라고 알린다. 답신은 룸 메시지로 올라가 방장이 받는다.
  const kind = roomsDb.getRoomByHostSession(fromSessionId) ? '룸' : '다른 대화';
  const header = `[신호] ${who}${kind} "${title}"(${project ? `프로젝트 ${project}, ` : ''}#${shortSessionId(fromSessionId)})에서 보냈습니다.`
    + ` 답을 그쪽에 알려야 하면 답에 "[신호 @#${shortSessionId(fromSessionId)}] 내용" 줄을 남기세요.`;
  return `${header}\n\n${task}`;
}

/**
 * 신호를 넣은 대화와 그 신호의 단계. 신호를 넣은 뒤 그 대화에서 처음 끝나는
 * 실행이 신호로 시작된 실행이다. 그 실행이 다시 신호를 보내면 한 단계 더 이어진
 * 것으로 센다. 실행이 끝날 때마다 꺼내 지우므로, 그 뒤 사용자가 직접 보낸 글로
 * 시작한 실행은 처음부터 다시 센다.
 */
const deliveredHops = new Map<string, { hop: number; deliveredAt: number }>();

/** 신호를 대화에 넣기 바로 전에 부른다. */
export function recordDeliveredSignal(sessionId: string, hop: number, deliveredAt: number = Date.now()): void {
  deliveredHops.set(sessionId, { hop, deliveredAt });
}

/** 끝난 실행이 신호로 시작된 것이면 그 단계, 아니면 0. 기록은 지운다. */
export function takeSignalHop(sessionId: string, runStartedAt: number | null): number {
  const delivered = deliveredHops.get(sessionId);
  deliveredHops.delete(sessionId);
  if (!delivered || runStartedAt === null || runStartedAt < delivered.deliveredAt) {
    return 0;
  }
  return delivered.hop;
}

/**
 * 룸으로 들어간 신호의 단계를 지우지 않고 본다. 룸은 신호 하나에 여러 차례가
 * 돌므로 실행 하나로 묶을 수 없다. 대신 들어온 지 `withinMs` 안이면 이어진 것으로 본다.
 */
export function peekSignalHop(sessionId: string, withinMs: number, now: number = Date.now()): number {
  const delivered = deliveredHops.get(sessionId);
  if (!delivered || now - delivered.deliveredAt > withinMs) {
    return 0;
  }
  return delivered.hop;
}

/** 지금 보낼 신호가 걸리면 부르는 것. 실행기가 켜질 때 건다 — 다음 확인까지 기다리지 않게. */
let signalWaker: (() => void) | null = null;

export function setSignalWaker(waker: (() => void) | null): void {
  signalWaker = waker;
}

/** 테스트에서 단계 기록을 비운다. */
export function resetSignalHopsForTest(): void {
  deliveredHops.clear();
}

/** 보내지 못한 신호를 보낸 대화의 예약 목록에 실패로 남긴다. 말없이 사라지지 않게. */
function recordSignalFailure(input: {
  userId: number;
  fromSessionId: string;
  task: string;
  target: string;
  at: Date;
  reason: string;
}): void {
  const row = scheduledMessagesDb.create({
    userId: input.userId,
    sessionId: input.fromSessionId,
    content: `[신호 @${input.target}] ${input.task}`,
    options: { signalFailed: true },
    scheduledFor: input.at,
  });
  scheduledMessagesDb.markFailed(row.id, input.reason);
  console.warn('[Signals] 신호를 보내지 못했습니다', { fromSessionId: input.fromSessionId, target: input.target, reason: input.reason });
}

/**
 * 끝난 실행의 답에서 신호 줄을 읽어 대상 대화 앞으로 건다.
 *
 * 걸린 예약 행을 돌려준다(지금 보낼 것이 있으면 부른 쪽이 실행기를 깨운다).
 */
export function sendSignalsFromReply(input: {
  sessionId: string;
  userId: number;
  text: string;
  /** 이 답을 낸 실행이 신호로 시작됐다면 그 단계(`takeSignalHop`). */
  previousHop: number;
  now?: Date;
}): ScheduledMessageRow[] {
  const now = input.now ?? new Date();
  const signals = parseSignalLines(input.text, now);
  if (signals.length === 0) {
    return [];
  }

  const hop = input.previousHop + 1;
  const created: ScheduledMessageRow[] = [];
  for (const signal of signals) {
    const fail = (reason: string) => recordSignalFailure({
      userId: input.userId,
      fromSessionId: input.sessionId,
      task: signal.task,
      target: signal.target,
      at: signal.at,
      reason,
    });

    if (hop > MAX_SIGNAL_HOPS) {
      fail(`신호가 ${MAX_SIGNAL_HOPS}번 연달아 이어져 더 보내지 않았습니다. 대화끼리 서로 깨우는 반복을 막으려는 것입니다.`);
      continue;
    }
    const resolved = resolveSignalTarget(signal.target, input.sessionId);
    if (!resolved.ok) {
      fail(resolved.reason);
      continue;
    }
    const { target } = resolved;

    const content = buildSignalContent(input.sessionId, signal.task, false);
    // 이미 같은 신호가 같은 분에 걸려 있으면 다시 걸지 않는다.
    const sameMinute = (a: Date, b: Date) => Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);
    const duplicate = scheduledMessagesDb.listPendingForSession(target.sessionId)
      .some((row) => row.content === content && sameMinute(new Date(row.scheduled_for), signal.at));
    if (duplicate) {
      continue;
    }

    created.push(scheduledMessagesDb.create({
      userId: input.userId,
      sessionId: target.sessionId,
      content,
      options: { signal: { fromSessionId: input.sessionId, hop } satisfies SignalOptions },
      scheduledFor: signal.at,
    }));
  }
  if (created.some((row) => new Date(row.scheduled_for).getTime() <= now.getTime())) {
    signalWaker?.();
  }
  return created;
}
