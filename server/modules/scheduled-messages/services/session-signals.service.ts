import path from 'node:path';

import { appConfigDb, projectsDb, roomsDb, scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import type { ScheduledMessageRow } from '@/modules/database/index.js';
import { parseSignalLines, shortSessionId } from '@/shared/schedule-time.js';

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
  /** 맡긴 일에 대한 회신인지. 회신에는 다시 자동 회신하지 않는다 — 핑퐁을 막는다. */
  isReply?: boolean;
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
    isReply: record.isReply === true,
  };
}

export { shortSessionId };

export type SignalTarget = {
  sessionId: string;
  shortId: string;
  title: string;
  /** 프로젝트 폴더 이름. `프로젝트폴더/제목` 주소에 쓴다. */
  projectName: string;
  /** 사이드바에 보이는 프로젝트 이름. 사용자가 바꾼 이름이 있으면 그것이다. */
  projectLabel: string;
  projectPath: string;
  provider: string;
  /** 룸이 된 대화면 true. 신호는 룸 메시지로 올라가 방장이 받는다. */
  isRoom: boolean;
  updatedAt: string;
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
  // 대화는 많고 프로젝트는 적다. 같은 프로젝트의 이름을 대화마다 다시 묻지 않는다.
  const labels = new Map<string, string>();
  const labelOf = (projectPath: string | null): string => {
    const key = projectPath ?? '';
    const known = labels.get(key);
    if (known !== undefined) return known;
    const label = (projectPath && projectsDb.getCustomProjectName(projectPath)?.trim()) || projectNameOf(projectPath);
    labels.set(key, label);
    return label;
  };
  return sessionsDb.getAllSessions()
    .filter((row) => !isRoomParticipantOnly(row.session_id))
    .map((row) => ({
      sessionId: row.session_id,
      shortId: shortSessionId(row.session_id),
      title: (row.custom_name ?? '').trim(),
      projectName: projectNameOf(row.project_path),
      projectLabel: labelOf(row.project_path),
      projectPath: row.project_path ?? '',
      provider: row.provider,
      isRoom: Boolean(roomsDb.getRoomByHostSession(row.session_id)),
      updatedAt: row.updated_at,
    }));
}

/**
 * 못 찾은 까닭. 룸 참가자를 가리킨 것이면 그렇다고, 그 룸으로 보내라고 알려 준다.
 * 그 밖에는 그냥 없는 대화다.
 */
function describeMissingTarget(wanted: string): string {
  const idLike = wanted.replace(/^#/u, '').replace(/-/g, '').toLowerCase();
  const lower = wanted.toLowerCase();
  const participant = sessionsDb.getAllSessions().find((row) => {
    if (!isRoomParticipantOnly(row.session_id)) return false;
    const compact = row.session_id.replace(/-/g, '').toLowerCase();
    return row.session_id === wanted
      || (idLike.length >= 6 && /^[0-9a-f]+$/u.test(idLike) && (compact.endsWith(idLike) || compact.startsWith(idLike)))
      || (row.custom_name ?? '').trim().toLowerCase() === lower;
  });
  if (participant) {
    const room = roomsDb.getRoom(roomsDb.getParticipantBySession(participant.session_id)?.room_id ?? '');
    return room
      ? `"${wanted}" 는 룸 참가자라 직접 받지 못합니다. 그 룸(#${shortSessionId(room.host_session_id)})으로 보내면 방장이 받습니다.`
      : `"${wanted}" 는 룸 참가자라 직접 받지 못합니다.`;
  }
  return `"${wanted}" 대화를 찾지 못했습니다.`;
}

/**
 * 입력창에서 고른 대화는 `프로젝트 · 제목(#번호)` 로 들어간다. 그 안의 번호가 대상이다 —
 * 제목은 사람이 알아보라고 붙인 것이라 겹치거나 바뀌어도 상관없다.
 */
function unwrapTitledAddress(wanted: string): string {
  const match = /\(\s*#?([0-9a-f]{6,})\s*\)\s*$/iu.exec(wanted);
  return match ? match[1] : wanted;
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
  const wanted = unwrapTitledAddress(spec.trim().replace(/^@/u, '').trim());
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
      // AI 는 대화 기록 파일 이름(공급자 세션 id)을 주소로 쓰기도 한다. 그것도 받는다.
      const providerId = (sessionsDb.getSessionById(target.sessionId)?.provider_session_id ?? '').replace(/-/g, '').toLowerCase();
      return compact.endsWith(idLike) || compact.startsWith(idLike)
        || (providerId.length > 0 && (providerId.startsWith(idLike) || providerId.endsWith(idLike)));
    });
    if (byId.length === 1) return { ok: true, target: byId[0] };
    if (byId.length > 1) return { ok: false, reason: `"${wanted}" 에 맞는 대화가 ${byId.length}개라 어디로 보낼지 모릅니다.` };
  }
  if (wanted.startsWith('#')) {
    return { ok: false, reason: describeMissingTarget(wanted) };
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
  return { ok: false, reason: describeMissingTarget(wanted) };
}

/**
 * 보낸 대화가 룸이고 대상이 그 룸의 참가자면 참가자의 룸 이름을 돌려준다. 방장
 * 자신이면 `SELF` 다. 참가자 이름, 참가자 대화의 제목, `#번호` 가운데 하나로 맞으면 된다.
 */
export const SELF = Symbol('self');

export function findOwnRoomParticipant(fromSessionId: string, spec: string): string | typeof SELF | null {
  const room = roomsDb.getRoomByHostSession(fromSessionId);
  if (!room) return null;
  const wanted = spec.trim().replace(/^@/u, '').trim().toLowerCase();
  if (!wanted) return null;
  const idLike = wanted.replace(/^#/u, '').replace(/-/g, '');
  for (const participant of roomsDb.listParticipants(room.room_id)) {
    if (!participant.session_id) continue;
    const title = (sessionsDb.getSessionById(participant.session_id)?.custom_name ?? '').trim().toLowerCase();
    const compact = participant.session_id.replace(/-/g, '').toLowerCase();
    if (participant.display_name.trim().toLowerCase() === wanted
      || (title && title === wanted)
      || (/^[0-9a-f]{6,}$/u.test(idLike) && (compact.endsWith(idLike) || compact.startsWith(idLike)))) {
      return participant.session_id === fromSessionId ? SELF : participant.display_name.trim();
    }
  }
  return null;
}

/**
 * 룸이 받은 신호의 보낸 쪽을 "이 룸에 일을 맡긴 대화" 로 보는 시간. 룸의 일은 몇 시간이
 * 걸리기도 하므로 넉넉히 둔다. 이 안에 그 대화로 보내는 신호는 회신이다.
 */
export const ROOM_REPLY_WINDOW_MS = 6 * 60 * 60_000;

/** 한 대화가 이 시간 안에 새로 내보낼 수 있는 신호 수. 회신은 세지 않는다. */
const SIGNAL_RATE_WINDOW_MS = 10 * 60_000;
export const MAX_SIGNALS_PER_WINDOW = 20;
const sentSignalTimes = new Map<string, number[]>();

/**
 * 신호가 반복으로 번지는지 본다. 막아야 하면 까닭, 아니면 null 이고, 보내도 되면
 * 보낸 것으로 센다.
 *
 * 두 가지로 막는다.
 * - 사슬: 신호로 시작된 실행이 또 신호를 보내며 이어진 횟수. 일반 대화만 센다 —
 *   룸은 한 라운드에 여러 차례가 돌며 여러 대화에 일을 맡기고 회신을 받으므로,
 *   차례마다 사슬이 이어진 것으로 보면 정상적인 일이 금방 막힌다.
 * - 빈도: 한 대화(룸 포함)가 짧은 시간에 내보내는 신호 수. 룸도 이것으로 막힌다.
 */
export function checkSignalLoop(fromSessionId: string, hop: number, now: number = Date.now()): string | null {
  const isRoom = Boolean(roomsDb.getRoomByHostSession(fromSessionId));
  if (!isRoom && hop > MAX_SIGNAL_HOPS) {
    return `신호가 ${MAX_SIGNAL_HOPS}번 연달아 이어져 더 보내지 않았습니다. 대화끼리 서로 깨우는 반복을 막으려는 것입니다.`;
  }
  const recent = (sentSignalTimes.get(fromSessionId) ?? []).filter((at) => now - at < SIGNAL_RATE_WINDOW_MS);
  if (recent.length >= MAX_SIGNALS_PER_WINDOW) {
    sentSignalTimes.set(fromSessionId, recent);
    return `${Math.round(SIGNAL_RATE_WINDOW_MS / 60_000)}분 동안 신호를 ${MAX_SIGNALS_PER_WINDOW}개 넘게 보내 잠시 막았습니다. 반복으로 번지는 것을 막으려는 것입니다.`;
  }
  recent.push(now);
  sentSignalTimes.set(fromSessionId, recent);
  return null;
}

/** 후보를 고를 때 한 번에 보여 주는 수. */
const MAX_SIGNAL_CANDIDATES = 8;

function describeCandidate(target: SignalTarget): string {
  return `${target.isRoom ? '[룸] ' : ''}${target.title}(${target.projectName}) #${target.shortId}`;
}

/**
 * 못 찾은 대상 대신 권할 대화. 이름이 비슷한 것, 보낸 대화와 같은 프로젝트인 것,
 * 최근에 쓴 것 순이다.
 */
export function suggestSignalTargets(spec: string, fromSessionId: string | null): SignalTarget[] {
  const wanted = spec.replace(/^[@#]/u, '').trim().toLowerCase();
  const tokens = wanted.split(/[\s/_\-.,·]+/u).filter((token) => token.length >= 2);
  const fromProject = fromSessionId ? sessionsDb.getSessionById(fromSessionId)?.project_path ?? null : null;
  const score = (target: SignalTarget): number => {
    const haystack = `${target.title} ${target.projectName}`.toLowerCase();
    const nameHits = tokens.filter((token) => haystack.includes(token)).length
      + (target.title && wanted.includes(target.title.toLowerCase()) ? 2 : 0);
    return nameHits * 10 + (target.projectPath === fromProject ? 5 : 0);
  };
  return listSignalTargets()
    .filter((target) => target.title && target.sessionId !== fromSessionId)
    .map((target) => ({ target, score: score(target) }))
    .filter(({ score: value }) => value > 0)
    .sort((a, b) => b.score - a.score || b.target.updatedAt.localeCompare(a.target.updatedAt))
    .slice(0, MAX_SIGNAL_CANDIDATES)
    .map(({ target }) => target);
}

/** 못 찾은 신호를 보낸 쪽에 돌려보내는 글. */
function buildFailureNotice(target: string, task: string, reason: string, candidates: SignalTarget[]): string {
  const list = candidates.length > 0
    ? `보낼 수 있는 대화 후보:\n${candidates.map((candidate) => `- ${describeCandidate(candidate)}`).join('\n')}\n맞는 대화가 있으면 "[신호 @#번호] 내용" 줄로 다시 보내세요. 없으면 사용자에게 그 대화의 주소(대화 머리글의 #번호)를 물어보세요.`
    : '맞는 대화가 없습니다. 사용자에게 그 대화의 주소(대화 머리글의 #번호)를 물어보세요.';
  return `[신호 실패] "@${target}" 로 보낸 신호가 가지 않았습니다. ${reason}\n${list}\n\n보내려던 내용:\n${task}`;
}

/** 받는 대화에 실리는 글. 누가 보냈고 어떻게 답하는지를 앞에 붙인다. */
export function buildSignalContent(fromSessionId: string, task: string, byUser: boolean, toSessionId?: string | null): string {
  const from = sessionsDb.getSessionById(fromSessionId);
  const title = (from?.custom_name ?? '').trim() || '(제목 없음)';
  const project = projectNameOf(from?.project_path ?? null);
  const who = byUser ? '사용자가 ' : '';
  // 룸에서 보낸 것이면 룸이라고 알린다. 답신은 룸 메시지로 올라가 방장이 받는다.
  const kind = roomsDb.getRoomByHostSession(fromSessionId) ? '룸' : '다른 대화';
  const address = shortSessionId(fromSessionId);
  // 룸은 한 라운드에 여러 차례가 돌아 "일이 끝난 때" 를 정할 수 없어 자동 회신이 없다.
  // 그래서 룸에는 결과를 직접 보내라고 적는다. 일반 대화는 끝나면 서버가 돌려준다.
  const toRoom = Boolean(toSessionId && roomsDb.getRoomByHostSession(toSessionId));
  const howToAnswer = toRoom
    ? ` 이 룸에는 자동 회신이 없습니다. 일을 마치면 결과(한 일, 결론, 남은 문제)를 줄 맨 앞에 "@#${address} 결과" 로 써서 그쪽에 보내세요(빈 줄까지가 보내는 내용입니다).`
    : ' 이 일을 마치면 마지막 답이 그쪽에 자동으로 전해집니다. 따로 회신 줄을 쓰지 말고, 마지막 답에 결과(한 일, 결론, 남은 문제)를 정리해 쓰세요.';
  const header = `[신호] ${who}${kind} "${title}"(${project ? `프로젝트 ${project}, ` : ''}#${address})에서 보냈습니다.${howToAnswer}`;
  return `${header}\n\n${task}`;
}

/** 자동 회신에 싣는 답의 최대 길이. 넘으면 앞을 줄이고 원래 대화를 보라고 적는다. */
const MAX_REPLY_CHARS = 8_000;

/** 맡긴 일을 마친 대화가 보낸 쪽에 돌려주는 글. */
export function buildReplyContent(fromSessionId: string, reply: string, outcome: 'done' | 'failed' | 'aborted'): string {
  const from = sessionsDb.getSessionById(fromSessionId);
  const title = (from?.custom_name ?? '').trim() || '(제목 없음)';
  const project = projectNameOf(from?.project_path ?? null);
  const where = `"${title}"(${project ? `프로젝트 ${project}, ` : ''}#${shortSessionId(fromSessionId)})`;
  const state = outcome === 'done'
    ? '맡긴 일을 마치고 답했습니다.'
    : outcome === 'aborted'
      ? '맡긴 일을 하다가 중간에 멈췄습니다(사용자가 멈췄거나 다른 일이 끼어들었습니다).'
      : '맡긴 일을 하다가 오류로 끝났습니다.';
  let body = reply.trim();
  if (body.length > MAX_REPLY_CHARS) {
    body = `…(앞부분 생략 — 전체는 그 대화에서 보세요)\n${body.slice(-MAX_REPLY_CHARS)}`;
  }
  return `[회신] ${where} 가 ${state}\n\n${body || '(남긴 답이 없습니다.)'}`;
}

/**
 * 신호를 넣은 대화와 그 신호의 단계. 신호를 넣은 뒤 그 대화에서 처음 끝나는
 * 실행이 신호로 시작된 실행이다. 그 실행이 다시 신호를 보내면 한 단계 더 이어진
 * 것으로 센다. 실행이 끝날 때마다 꺼내 지우므로, 그 뒤 사용자가 직접 보낸 글로
 * 시작한 실행은 처음부터 다시 센다.
 */
type DeliveredSignal = {
  hop: number;
  deliveredAt: number;
  /** 보낸 대화. 자동 회신이 여기로 간다. */
  fromSessionId: string | null;
  /** 받은 것이 회신이면 다시 자동 회신하지 않는다. */
  isReply: boolean;
  /** 이 실행이 이미 보낸 쪽에 직접 답했는지(신호 줄·도구). 그러면 자동 회신은 하지 않는다. */
  answered: boolean;
};

const deliveredHops = new Map<string, DeliveredSignal>();

/*
 * 이 기록은 재시작에도 남긴다. 사용자는 고칠 때마다 서버를 다시 띄우는데, 그 사이
 * 일하던 대화의 기록이 사라지면 끝날 때 자동 회신이 가지 않고, 회신이 회신으로
 * 알아보이지 않는다. 작아서 설정 저장소에 통째로 적는다.
 */
const DELIVERED_STATE_KEY = 'signal_delivered_state';
/** 이보다 오래된 기록은 읽을 때 버린다. 그만큼 끝나지 않은 일은 회신을 기다리지 않는다. */
const DELIVERED_STATE_MAX_AGE_MS = 24 * 60 * 60_000;
let deliveredLoaded = false;

function loadDelivered(): void {
  if (deliveredLoaded) return;
  deliveredLoaded = true;
  try {
    const raw = appConfigDb.get(DELIVERED_STATE_KEY);
    if (!raw) return;
    const now = Date.now();
    for (const [sessionId, entry] of Object.entries(JSON.parse(raw) as Record<string, DeliveredSignal>)) {
      if (entry && typeof entry.deliveredAt === 'number' && now - entry.deliveredAt < DELIVERED_STATE_MAX_AGE_MS && !deliveredHops.has(sessionId)) {
        deliveredHops.set(sessionId, entry);
      }
    }
  } catch (error) {
    console.warn('[Signals] 신호 기록을 읽지 못했습니다', { error: error instanceof Error ? error.message : String(error) });
  }
}

function saveDelivered(): void {
  try {
    appConfigDb.set(DELIVERED_STATE_KEY, JSON.stringify(Object.fromEntries(deliveredHops)));
  } catch (error) {
    console.warn('[Signals] 신호 기록을 적지 못했습니다', { error: error instanceof Error ? error.message : String(error) });
  }
}

/** 신호를 대화에 넣기 바로 전에 부른다. */
export function recordDeliveredSignal(
  sessionId: string,
  hop: number,
  deliveredAt: number = Date.now(),
  from: { fromSessionId?: string | null; isReply?: boolean } = {},
): void {
  loadDelivered();
  deliveredHops.set(sessionId, {
    // 회신은 맡긴 일이 끝났다는 뜻이라 사슬을 끊는다. 회신을 받고 새로 맡기는 일은
    // 처음부터 센다 — 그러지 않으면 일을 여러 번 맡기는 대화(룸 방장)가 금방 막힌다.
    // 회신에는 자동 회신하지 않으므로 두 대화가 회신만으로 서로 깨우지는 않는다.
    hop: from.isReply ? 0 : hop,
    deliveredAt,
    fromSessionId: from.fromSessionId ?? null,
    isReply: from.isReply === true,
    answered: false,
  });
  saveDelivered();
}

/**
 * 넣으려던 신호가 들어가지 못했을 때 그 기록을 지운다. 남겨 두면 그 사이 끼어든 다른
 * 실행(사용자가 보낸 글)이 신호로 시작된 것으로 보여, 그 답이 엉뚱하게 회신으로 나간다.
 * 그 사이 다른 신호가 기록을 바꿨으면 건드리지 않는다.
 */
export function forgetDeliveredSignal(sessionId: string, deliveredAt: number): void {
  loadDelivered();
  if (deliveredHops.get(sessionId)?.deliveredAt === deliveredAt) {
    deliveredHops.delete(sessionId);
    saveDelivered();
  }
}

/**
 * 신호를 받은 대화가 보낸 쪽에 직접 답을 보냈다고 적는다. 자동 회신이 겹치지 않게
 * 한다. 그 신호가 회신인지(보낸 쪽에 답하는 것인지)를 돌려준다.
 */
export function noteSignalSentTo(fromSessionId: string, toSessionId: string): boolean {
  loadDelivered();
  const delivered = deliveredHops.get(fromSessionId);
  if (delivered && delivered.fromSessionId === toSessionId) {
    delivered.answered = true;
    saveDelivered();
    return true;
  }
  return false;
}

/** 지금 이 대화(룸)를 깨운 신호를 보낸 대화. 지우지 않고 본다. */
export function peekSignalSender(sessionId: string, withinMs: number, now: number = Date.now()): string | null {
  loadDelivered();
  const delivered = deliveredHops.get(sessionId);
  if (!delivered || now - delivered.deliveredAt > withinMs) {
    return null;
  }
  return delivered.fromSessionId;
}

/** 끝난 실행이 신호로 시작된 것이면 그 기록, 아니면 null. 기록은 지운다. */
export function takeDeliveredSignal(sessionId: string, runStartedAt: number | null): DeliveredSignal | null {
  loadDelivered();
  const delivered = deliveredHops.get(sessionId);
  if (deliveredHops.delete(sessionId)) {
    saveDelivered();
  }
  if (!delivered || runStartedAt === null || runStartedAt < delivered.deliveredAt) {
    return null;
  }
  return delivered;
}

/** 끝난 실행이 신호로 시작된 것이면 그 단계, 아니면 0. 기록은 지운다. */
export function takeSignalHop(sessionId: string, runStartedAt: number | null): number {
  return takeDeliveredSignal(sessionId, runStartedAt)?.hop ?? 0;
}

/**
 * 신호로 시작된 실행이 끝났을 때, 그 대화가 보낸 쪽에 직접 답하지 않았으면
 * 마지막 답을 보낸 쪽에 돌려준다. 받는 AI 가 회신을 잊어도 일이 끊기지 않게 한다.
 *
 * 회신으로 시작된 실행에는 하지 않는다 — 두 대화가 서로 회신을 주고받으며 끝없이
 * 깨우는 일을 막는다.
 */
export function sendAutoReply(input: {
  sessionId: string;
  userId: number;
  delivered: DeliveredSignal;
  reply: string;
  outcome: 'done' | 'failed' | 'aborted';
  now?: Date;
}): ScheduledMessageRow | null {
  const { delivered } = input;
  if (!delivered.fromSessionId || delivered.isReply || delivered.answered) {
    return null;
  }
  if (delivered.fromSessionId === input.sessionId || !sessionsDb.getSessionById(delivered.fromSessionId)) {
    return null;
  }
  const row = scheduledMessagesDb.create({
    userId: input.userId,
    sessionId: delivered.fromSessionId,
    content: buildReplyContent(input.sessionId, input.reply, input.outcome),
    options: { signal: { fromSessionId: input.sessionId, hop: delivered.hop + 1, isReply: true } satisfies SignalOptions, autoReply: true },
    scheduledFor: input.now ?? new Date(),
  });
  signalWaker?.();
  return row;
}

/**
 * 룸으로 들어간 신호의 단계를 지우지 않고 본다. 룸은 신호 하나에 여러 차례가
 * 돌므로 실행 하나로 묶을 수 없다. 대신 들어온 지 `withinMs` 안이면 이어진 것으로 본다.
 */
export function peekSignalHop(sessionId: string, withinMs: number, now: number = Date.now()): number {
  loadDelivered();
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

/** 지금 보낼 신호를 걸었으니 실행기를 깨운다. */
export function wakeSignalDispatcher(): void {
  signalWaker?.();
}

/** 테스트에서 재시작을 흉내 낸다. 메모리만 비우고 저장된 기록은 둔다. */
export function simulateSignalStateRestartForTest(): void {
  deliveredHops.clear();
  deliveredLoaded = false;
}

/** 테스트에서 단계 기록을 비운다. */
export function resetSignalHopsForTest(): void {
  deliveredHops.clear();
  deliveredLoaded = false;
  sentSignalTimes.clear();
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
  /** 이 실행을 시킨 대화. 그쪽으로 가는 신호는 회신이다 — 받는 쪽이 다시 자동 회신하지 않는다. */
  replyTo?: string | null;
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

    // 자기 자신(룸이면 방장 이름·룸 주소 포함)을 가리킨 것은 신호가 아니라 그냥 예약이다.
    const selfSchedule = () => created.push(scheduledMessagesDb.create({
      userId: input.userId,
      sessionId: input.sessionId,
      content: signal.task,
      options: { scheduledByReply: true },
      scheduledFor: signal.at,
    }));
    const ownParticipant = findOwnRoomParticipant(input.sessionId, signal.target);
    if (ownParticipant === SELF) {
      selfSchedule();
      continue;
    }
    // 룸이 자기 참가자에게 보낸 신호는 룸 안의 부름이다. 룸에 "@이름" 글로 넣는다.
    if (ownParticipant) {
      // 룸 안의 일이라 신호 횟수에 넣지 않는다. 룸 예약과 같다.
      created.push(scheduledMessagesDb.create({
        userId: input.userId,
        sessionId: input.sessionId,
        content: `@${ownParticipant} ${signal.task}`,
        options: { scheduledByReply: true },
        scheduledFor: signal.at,
      }));
      continue;
    }
    const resolved = resolveSignalTarget(signal.target, input.sessionId);
    if (!resolved.ok) {
      const candidates = suggestSignalTargets(signal.target, input.sessionId);
      const hint = candidates.length > 0 ? ` 후보: ${candidates.map(describeCandidate).join(', ')}` : '';
      fail(`${resolved.reason}${hint}`);
      // 보낸 쪽은 실패를 모른 채 넘어간다. 후보를 붙여 돌려보내 다시 보내게 한다.
      created.push(scheduledMessagesDb.create({
        userId: input.userId,
        sessionId: input.sessionId,
        content: buildFailureNotice(signal.target, signal.task, resolved.reason, candidates),
        // 알림은 일을 맡기는 것이 아니다. 회신처럼 사슬을 끊고, 다시 자동 회신하지 않는다.
        options: { signal: { fromSessionId: input.sessionId, hop, isReply: true } satisfies SignalOptions, signalFailureNotice: true },
        scheduledFor: now,
      }));
      continue;
    }
    const { target } = resolved;
    if (target.sessionId === input.sessionId) {
      selfSchedule();
      continue;
    }
    // 일을 맡긴 쪽에 보내는 회신은 막지 않는다 — 결과가 끊기는 것이 가장 나쁘다.
    // 회신에는 자동 회신하지 않으므로 반복이 되지 않는다. 횟수는 그 밖의, 다른
    // 대화로 새로 나가는 신호만 센다(룸 안의 부름과 자기 예약도 세지 않는다).
    const isReply = Boolean(input.replyTo) && input.replyTo === target.sessionId;
    const blocked = isReply ? null : checkSignalLoop(input.sessionId, hop);
    if (blocked) {
      fail(blocked);
      continue;
    }

    const content = buildSignalContent(input.sessionId, signal.task, false, target.sessionId);
    // 이미 같은 신호가 같은 분에 걸려 있으면 다시 걸지 않는다.
    const sameMinute = (a: Date, b: Date) => Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);
    const duplicate = scheduledMessagesDb.listPendingForSession(target.sessionId)
      .some((row) => row.content === content && sameMinute(new Date(row.scheduled_for), signal.at));
    if (duplicate) {
      continue;
    }

    noteSignalSentTo(input.sessionId, target.sessionId);
    created.push(scheduledMessagesDb.create({
      userId: input.userId,
      sessionId: target.sessionId,
      content,
      options: { signal: { fromSessionId: input.sessionId, hop, ...(isReply ? { isReply: true } : {}) } satisfies SignalOptions },
      scheduledFor: signal.at,
    }));
  }
  if (created.some((row) => new Date(row.scheduled_for).getTime() <= now.getTime())) {
    signalWaker?.();
  }
  return created;
}
