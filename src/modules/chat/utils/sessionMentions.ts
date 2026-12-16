import type { SignalTarget } from '@/shared/types';

/**
 * 입력창에 다른 대화를 넣는 `#` 고르기와 사이드바 끌어다 놓기가 함께 쓰는 순수 함수.
 *
 * 넣는 글은 `@프로젝트 · 제목(#짧은번호)` 이다. 제목은 첫 질문이라 `안녕` 처럼 겹치기
 * 쉬워 프로젝트를 앞에 둔다. 사람은 이름으로 알아보고, 서버와 AI 는 괄호 안의
 * `#번호` 로 대상을 찾는다. 이름이 없으면 `@#짧은번호` 만 넣는다.
 */

/** 사이드바 대화를 끌 때 싣는 전용 형식. 파일 끌어다 놓기와 섞이지 않는다. */
export const SESSION_DRAG_MIME = 'application/x-ai-cli-session';

/** 끌어다 놓을 때 싣는 대화 정보. */
export type DraggedSession = {
  sessionId: string;
  shortId: string;
  title: string;
  /** 사이드바에 보이는 프로젝트 이름. */
  projectLabel: string;
};

/** 목록에 한 번에 보이는 수. */
export const MAX_SESSION_MENTION_RESULTS = 8;
/** 토큰에 넣는 제목의 최대 길이. 긴 제목(첫 질문이 제목인 대화)이 입력창을 덮지 않게 한다. */
const MAX_TOKEN_TITLE_CHARS = 30;
/** 서버는 번호 앞의 이름을 80자까지 읽는다. 제목과 합쳐도 넘지 않게 한다. */
const MAX_TOKEN_PROJECT_CHARS = 30;

/** 대화의 짧은 주소. 서버의 `shortSessionId` 와 같은 규칙(id 뒤쪽 8자리)이다. */
export function shortSessionAddress(sessionId: string): string {
  return sessionId.replace(/-/g, '').slice(-8).toLowerCase();
}

export type SessionMentionQuery = {
  /** `#` 의 위치. */
  start: number;
  /** `#` 뒤에 쓴 글. */
  query: string;
};

/**
 * 커서 앞에서 쓰고 있는 `#` 고르기를 찾는다.
 *
 * `#` 앞이 줄 시작이거나 공백일 때만 연다 — 단어 중간의 `#` (`이슈#12`)는 아니다.
 * `#` 뒤에 공백이 오면 닫는다. 그래서 마크다운 제목(`# 제목`)은 열리지 않는다.
 */
export function findSessionMentionQuery(text: string, caret: number): SessionMentionQuery | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  const start = before.lastIndexOf('#');
  if (start === -1) return null;
  if (start > 0 && !/\s/u.test(before[start - 1])) return null;
  const query = before.slice(start + 1);
  if (/\s/u.test(query)) return null;
  // `##`, `###` 처럼 이어 쓴 제목 표시는 고르기가 아니다.
  if (query.startsWith('#')) return null;
  return { start, query };
}

function timeOf(target: SignalTarget): number {
  const parsed = target.updatedAt ? Date.parse(target.updatedAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 고를 수 있는 대화를 거른다. 제목·프로젝트 폴더·짧은 번호 가운데 하나에 쓴 글이
 * 들어 있으면 남기고, 최근에 움직인 대화부터 보인다. 지금 대화는 뺀다.
 */
export function filterSessionMentionTargets(
  targets: SignalTarget[],
  query: string,
  currentSessionId: string | null | undefined,
  limit = MAX_SESSION_MENTION_RESULTS,
): SignalTarget[] {
  const wanted = query.trim().toLowerCase().replace(/^#/u, '');
  return targets
    .filter((target) => target.sessionId !== currentSessionId)
    .filter((target) => {
      if (!wanted) return true;
      return target.title.toLowerCase().includes(wanted)
        || target.projectName.toLowerCase().includes(wanted)
        || target.projectLabel.toLowerCase().includes(wanted)
        || target.shortId.toLowerCase().startsWith(wanted);
    })
    .sort((a, b) => timeOf(b) - timeOf(a))
    .slice(0, limit);
}

/** 이름을 토큰 안에 넣을 수 있게 다듬는다. 괄호·쉼표·`@`·줄바꿈은 서버가 읽을 때 토큰을 깨므로 바꾼다. */
function tokenPart(name: string, maxChars: number): string {
  const flat = name.replace(/[\r\n(),@]/gu, ' ').replace(/\s+/gu, ' ').trim();
  return flat.length > maxChars ? `${flat.slice(0, maxChars).trimEnd()}…` : flat;
}

/** 입력창에 넣는 대화 토큰. `@프로젝트 · 제목(#번호)`, 둘 다 없으면 `@#번호`. */
export function buildSessionMentionToken(target: { projectLabel: string; title: string; shortId: string }): string {
  const name = [
    tokenPart(target.projectLabel, MAX_TOKEN_PROJECT_CHARS),
    tokenPart(target.title, MAX_TOKEN_TITLE_CHARS),
  ].filter(Boolean).join(' · ');
  return name ? `@${name}(#${target.shortId})` : `@#${target.shortId}`;
}

/** `@` 자리가 이미 넣은 대화 토큰의 시작인지 본다. 파일 고르기(`@`)가 토큰을 덮어쓰지 않게 한다. */
export function isSessionMentionTokenAt(text: string, atIndex: number): boolean {
  return /^@(?:[^\r\n()@]+\(#\w{8}\)|#\w{8})/u.test(text.slice(atIndex));
}

/**
 * `start`..`end` 자리를 토큰으로 바꾸고 뒤에 공백 하나를 둔다. 커서는 그 공백 뒤다.
 * 앞 글자가 공백이 아니면 앞에도 공백을 넣어 앞 단어와 붙지 않게 한다.
 */
export function insertSessionMentionToken(
  text: string,
  start: number,
  end: number,
  token: string,
): { text: string; caret: number } {
  const head = text.slice(0, start);
  const tail = text.slice(end);
  const lead = head && !/\s$/u.test(head) ? ' ' : '';
  const trail = tail.startsWith(' ') ? '' : ' ';
  const next = `${head}${lead}${token}${trail}${tail}`;
  return { text: next, caret: head.length + lead.length + token.length + 1 };
}

/** 끌어온 자료에서 대화 정보를 읽는다. 다른 것을 끌어왔으면 null. */
export function readDraggedSession(dataTransfer: Pick<DataTransfer, 'getData' | 'types'> | null): DraggedSession | null {
  if (!dataTransfer || !Array.from(dataTransfer.types ?? []).includes(SESSION_DRAG_MIME)) return null;
  try {
    const parsed = JSON.parse(dataTransfer.getData(SESSION_DRAG_MIME)) as Partial<DraggedSession>;
    if (!parsed || typeof parsed.sessionId !== 'string' || !parsed.sessionId) return null;
    return {
      sessionId: parsed.sessionId,
      shortId: typeof parsed.shortId === 'string' && parsed.shortId ? parsed.shortId : shortSessionAddress(parsed.sessionId),
      title: typeof parsed.title === 'string' ? parsed.title : '',
      projectLabel: typeof parsed.projectLabel === 'string' ? parsed.projectLabel : '',
    };
  } catch {
    return null;
  }
}

/** 사이드바에서 대화를 끌기 시작할 때 자료를 싣는다. 다른 입력칸에 놓으면 토큰 글이 들어간다. */
export function writeDraggedSession(dataTransfer: DataTransfer, session: DraggedSession): void {
  dataTransfer.setData(SESSION_DRAG_MIME, JSON.stringify(session));
  dataTransfer.setData('text/plain', buildSessionMentionToken(session));
  dataTransfer.effectAllowed = 'copy';
}
