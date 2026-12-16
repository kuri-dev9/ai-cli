/**
 * 사람이 적은 예약 시각을 읽는다. `/예약` 명령과, 룸 참가자가 답에 남긴
 * `[예약 …]` 줄이 같이 쓴다.
 *
 * 서버의 현지 시각 기준이다 — 사용자도 참가자도 벽시계 시각을 그대로 적는다.
 */

/**
 * 시각만 적었는데 이만큼 안쪽으로 이미 지났으면 내일이 아니라 지금으로 본다.
 * "14:45 에 해 줘" 라고 한 답이 14:45 를 살짝 넘겨 끝나면 하루 뒤로 밀리던 것을 막는다.
 */
const RECENTLY_PASSED_MS = 10 * 60 * 1000;

const RELATIVE = /^\+?\s*(\d+)\s*(분|m|min|mins|minutes?|시간|h|hr|hrs|hours?)(?:\s*(?:뒤|후|later))?(?=\s|$)/iu;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?=\s|$)/u;
const CLOCK = /^(\d{1,2}):(\d{2})(?=\s|$)/u;

/**
 * 글 맨 앞의 예약 시각을 읽고 나머지를 돌려준다. 시각을 못 읽으면 null.
 *
 * "+20분", "20분 뒤", "2시간 후", "14:50", "2026-11-02 14:50" 을 받는다.
 */
export function splitScheduleSpec(text: string, now: Date): { at: Date; rest: string } | null {
  const value = text.trimStart();

  const relative = RELATIVE.exec(value);
  if (relative) {
    const amount = Number(relative[1]);
    const unitMs = /^(시간|h|hr|hrs|hours?)$/iu.test(relative[2]) ? 60 * 60 * 1000 : 60 * 1000;
    return { at: new Date(now.getTime() + amount * unitMs), rest: value.slice(relative[0].length).trim() };
  }

  const absolute = DATE_TIME.exec(value);
  if (absolute) {
    const [, year, month, day, hour, minute] = absolute.map(Number);
    if (hour > 23 || minute > 59) return null;
    return { at: new Date(year, month - 1, day, hour, minute), rest: value.slice(absolute[0].length).trim() };
  }

  const clock = CLOCK.exec(value);
  if (clock) {
    const hour = Number(clock[1]);
    const minute = Number(clock[2]);
    if (hour > 23 || minute > 59) return null;
    let at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    if (at.getTime() <= now.getTime()) {
      if (now.getTime() - at.getTime() <= RECENTLY_PASSED_MS) {
        // 방금 지난 시각이다. 다음 확인 때 바로 나가게 지금으로 둔다.
        at = new Date(now.getTime());
      } else {
        at.setDate(at.getDate() + 1);
      }
    }
    return { at, rest: value.slice(clock[0].length).trim() };
  }

  return null;
}

/** 시각만 적힌 글을 읽는다. 시각 뒤에 다른 말이 붙어 있으면 null. */
export function parseScheduleTime(spec: string, now: Date): Date | null {
  const split = splitScheduleSpec(spec, now);
  return split && !split.rest ? split.at : null;
}

/** 한 답에서 받는 예약 수. 실수로 줄줄이 적은 예약이 대화를 뒤덮지 않게. */
const MAX_SCHEDULES_PER_REPLY = 5;
/** 예약할 수 있는 가장 먼 시각. 그보다 먼 것은 거의 틀림없이 잘못 읽은 시각이다. */
const MAX_SCHEDULE_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 예약 줄. 목록 기호(`-`, `1.`), 인용(`>`), 굵게(`**`), 코드(`` ` ``)로 감싸 써도
 * 읽는다 — 꾸며 쓴 줄을 놓쳐 예약이 말없이 사라지는 일이 실제로 있었다.
 */
const SCHEDULE_LINE = /^[\s>*_`-]*(?:\d+[.)]\s*)?[*_`]*\[(?:예약|schedule)\s+([^\]]+?)\s*\][*_`]*\s*(.+?)[*_`]*\s*$/iu;

/**
 * 쓰는 법을 설명하며 문법을 코드로 감싸 보인 줄. 이런 설명이 실제 신호로 나가 엉뚱한
 * 대화를 깨운 일이 있었다. 진짜 줄과는 코드가 닫히는 자리로 가른다.
 *
 * - 설명: `` `[신호 @리오]`(등)는 … `` — 대괄호 바로 뒤에서 코드가 닫히고 띄어 쓰지 않고 말이 붙는다.
 * - 설명: `` `[신호 @대상] 할 일` 줄을 남기세요 `` — 할 일까지 코드 안에 있고, 닫힌 뒤에 말이 더 있다.
 * - 진짜: `` `[예약 +1분]` @리오 확인 `` — 대괄호 뒤에서 닫히고 띄어 쓴 뒤 할 일이 온다.
 * - 진짜: `` `[예약 +10분] 테스트 돌리기` `` — 줄 전체를 감쌌다.
 */
const QUOTED_SYNTAX_LINE = new RegExp(
  '^[\\s>*_-]*(?:\\d+[.)]\\s*)?[*_]*`\\[[^`\\]]*\\]'
  + '(?:`[^\\s]|[^`]+`[*_]*\\s*\\S)',
  'u',
);

/** 코드 블록(```) 밖에 있고, 문법을 설명하려 인용한 것이 아닌 줄만 돌려준다. 자리는 그대로 둔다(빈 줄로 바꾼다). */
function linesOutsideCode(text: string): string[] {
  let inFence = false;
  return text.split('\n').map((line) => {
    if (/^\s*(```|~~~)/u.test(line)) {
      inFence = !inFence;
      return '';
    }
    if (inFence || QUOTED_SYNTAX_LINE.test(line)) {
      return '';
    }
    return line;
  });
}

/** `[예약취소 #a1b2c3]`. 번호는 예약 목록에 붙은 짧은 번호다. 여러 개를 한 줄에 적어도 된다. */
const SCHEDULE_CANCEL_LINE = /\[(?:예약\s*취소|cancel\s*schedule|unschedule)\s+((?:#?[0-9a-f]{4,}[\s,]*)+)\]/giu;

/** 예약 번호. 화면의 예약 목록과 프롬프트, 취소 줄이 같은 길이를 쓴다. */
export function shortScheduleId(id: string): string {
  return id.replace(/-/g, '').slice(0, 6);
}

/**
 * AI 답에서 예약 줄(`[예약 14:50] 할 일`)을 읽는다. 지난 시각이나 너무 먼 시각,
 * 못 읽는 시각은 버리고, 같은 시각·같은 할 일은 한 번만 센다.
 */
export function parseScheduleLines(text: string, now: Date): Array<{ at: Date; task: string }> {
  const schedules: Array<{ at: Date; task: string }> = [];
  for (const line of linesOutsideCode(text)) {
    const match = SCHEDULE_LINE.exec(line);
    if (!match) continue;
    const at = parseScheduleTime(match[1], now);
    // 방금 지난 시각은 읽는 쪽이 지금으로 바꿔 준다. 그보다 이른 것은 버린다.
    if (!at || at.getTime() < now.getTime() || at.getTime() - now.getTime() > MAX_SCHEDULE_AHEAD_MS) continue;
    const task = match[2].trim();
    if (!task) continue;
    // 작업 중에 남긴 말과 마지막 말에 같은 줄을 두 번 쓰는 일이 흔하다.
    if (schedules.some((schedule) => schedule.task === task && schedule.at.getTime() === at.getTime())) continue;
    schedules.push({ at, task });
    if (schedules.length >= MAX_SCHEDULES_PER_REPLY) break;
  }
  return schedules;
}

/** 답에서 취소할 예약 번호들을 읽는다. 앞의 `#` 은 떼고 소문자로 맞춘다. */
export function parseScheduleCancels(text: string): string[] {
  const ids = new Set<string>();
  for (const match of linesOutsideCode(text).join('\n').matchAll(SCHEDULE_CANCEL_LINE)) {
    for (const token of match[1].split(/[\s,]+/)) {
      const id = token.replace(/^#/, '').toLowerCase();
      if (id.length >= 4) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * 다른 대화로 보내는 신호 줄.
 *
 * - `[신호 @대상] 할 일` — 지금 그 대화를 깨워 할 일을 건넨다.
 * - `[예약 14:50 @대상] 할 일` — 그 시각에 그 대화에서 할 일을 한다.
 *
 * 대상이 붙지 않은 `[예약 …]` 은 `parseScheduleLines` 몫이고, 여기서는 읽지 않는다.
 * 거꾸로 대상이 붙은 줄은 `parseScheduleLines` 가 시각을 못 읽어 버리므로 두 곳이
 * 같은 줄을 두 번 걸지 않는다.
 */
const SIGNAL_LINE = /^[\s>*_`-]*(?:\d+[.)]\s*)?[*_`]*\[(신호|signal|예약|schedule)\s+([^\]]+?)\s*\][*_`]*\s*(.+?)[*_`]*\s*$/iu;

/** 한 답에서 보내는 신호 수. 줄줄이 적은 신호가 다른 대화들을 한꺼번에 깨우지 않게. */
const MAX_SIGNALS_PER_REPLY = 5;

export function parseSignalLines(text: string, now: Date): Array<{ at: Date; task: string; target: string }> {
  const signals: Array<{ at: Date; task: string; target: string }> = [];
  const lines = linesOutsideCode(text);
  for (let index = 0; index < lines.length; index += 1) {
    const call = readCallBlockAt(lines, index);
    if (call) {
      // `@#주소 할 일`, `@4c3bd832 할 일` — 다른 대화를 바로 부른다. 내용은 `readCallBody` 범위다.
      // 룸 참가자 이름(`@에스터`)은 룸이 읽으므로 여기서는 건너뛰기만 한다.
      index = call.end;
      for (const target of call.targets.filter(isAddressTarget)) {
        const at = new Date(now.getTime());
        const sameDestination = signals.find((signal) => signal.target === target && signal.at.getTime() === at.getTime());
        if (sameDestination) {
          if (!sameDestination.task.split('\n').includes(call.task)) sameDestination.task = `${sameDestination.task}\n${call.task}`;
          continue;
        }
        if (signals.length >= MAX_SIGNALS_PER_REPLY) break;
        signals.push({ at, task: call.task, target });
      }
      continue;
    }
    const match = SIGNAL_LINE.exec(lines[index]) ?? SIGNAL_HEAD_LINE.exec(lines[index]);
    if (!match) continue;
    const isSignal = /^(신호|signal)$/iu.test(match[1]);
    const spec = match[2];
    const mark = spec.search(/(^|\s)[@#]/u);
    if (mark < 0) continue;
    const target = spec.slice(mark).trim().replace(/^@/u, '').replace(/^["'“]|["'”]$/gu, '').trim();
    if (!target) continue;
    const timePart = spec.slice(0, mark).trim();

    let at: Date | null;
    if (isSignal) {
      // 신호에 시각이 붙어 있으면 그것도 받는다. 없으면 지금이다.
      at = timePart ? parseScheduleTime(timePart, now) : new Date(now.getTime());
    } else {
      at = timePart ? parseScheduleTime(timePart, now) : null;
    }
    if (!at || at.getTime() < now.getTime() || at.getTime() - now.getTime() > MAX_SCHEDULE_AHEAD_MS) continue;

    let task = (match[3] ?? '').trim();
    // 아래 줄들도 내용이다 — 빈 줄, 다음 예약·신호·부르기 줄, 또는 `[END]` 까지(`readCallBody`).
    // 같은 줄에 내용을 쓰고 아래에 목록을 이어 적는 일이 흔해, 아래를 버리면 신호가 잘린다.
    if (CALL_END_TAIL.test(task)) {
      task = task.replace(CALL_END_TAIL, '').trim();
    } else {
      const { body, end } = readCallBody(lines, index + 1, task);
      index = Math.max(index, end);
      task = [task, ...body].join('\n').replace(/^\s*\n|\n\s*$/gu, '').trim();
    }
    if (!task) continue;

    // 같은 곳·같은 때로 가는 줄은 한 통으로 합친다. 줄마다 따로 보내면 받는 쪽에
    // 앞뒤 없는 조각이 여러 통 도착한다.
    const sameDestination = signals.find((signal) => signal.target === target && signal.at.getTime() === at!.getTime());
    if (sameDestination) {
      if (!sameDestination.task.split('\n').includes(task)) {
        sameDestination.task = `${sameDestination.task}\n${task}`;
      }
      continue;
    }
    if (signals.length >= MAX_SIGNALS_PER_REPLY) break;
    signals.push({ at, task, target });
  }
  return signals;
}

/** 내용 없이 대상만 적은 신호 머리 줄. 내용은 그 아래 줄들이다. */
const SIGNAL_HEAD_LINE = /^[\s>*_`-]*(?:\d+[.)]\s*)?[*_`]*\[(신호|signal|예약|schedule)\s+([^\]]+?)\s*\][*_`]*\s*()$/iu;
/** 예약·신호·작업·중지 줄의 시작. 여러 줄 내용이 여기서 끝난다. */
const BRACKET_LINE_START = /^[\s>*_`-]*(?:\d+[.)]\s*)?[*_`]*\[(?:신호|signal|예약|schedule|작업|task|중지|stop)/iu;

/**
 * 부르기 줄의 시작: 줄 맨 앞의 `@`. 룸 참가자(`@에스터`)든 다른 대화(`@#4c3bd832`,
 * `@로이(#4c3bd832)`)든 여기서 앞 부르기의 내용이 끝난다.
 */
export const CALL_LINE_START = /^[\s>*_-]*(?:\d+[.)]\s*)?[*_]*@\S/u;

/** 부르기 내용의 끝 표시. 줄 끝(또는 혼자 한 줄)의 `[END]`·`[끝]` 까지가 내용이다(사이에 빈 줄이 있어도 된다). */
const CALL_END_TAIL = /\s*[*_`]*\[(?:END|끝)\][*_`]*\s*$/iu;

/** 다른 대화의 주소 모양: `#4c3bd832`, `4c3bd832`(8자리), `로이(#4c3bd832)`. */
const ADDRESS_TARGET = /^(?:#[0-9a-f]{6,}|[0-9a-f]{8}|[^\n@()]{1,80}?\(\s*#?[0-9a-f]{6,}\s*\))$/iu;

/** 부르기 대상이 다른 대화의 주소인지(룸 참가자 이름이 아니라). */
export function isAddressTarget(target: string): boolean {
  return ADDRESS_TARGET.test(target.trim());
}

/**
 * 부르기 줄의 머리: 줄 맨 앞에 `@대상` 이 하나 이상(`@A, @B`, `@A @B`) 오고, 그 뒤가
 * 내용의 첫 줄이다. 대상은 `제목(#주소)`, `#주소`, 그 밖의 이름 한 덩어리다.
 */
const CALL_TARGET = '@(?:[^\\n@(),]{1,80}?\\(\\s*#?[0-9a-f]{6,}\\s*\\)|#?[0-9a-f]{6,}(?![^\\s,，、:：])|[^\\s,，、:：@]+)';
const CALL_HEAD = new RegExp(
  `^[\\s>*_-]*(?:\\d+[.)]\\s*)?[*_]*(${CALL_TARGET}(?:[\\s,，、]*(?:와|과|및|and)?[\\s,，、]*${CALL_TARGET})*)[*_]*(?:[\\s:：,，]+(.*))?$`,
  'iu',
);

/**
 * 부르기 줄 아래로 이어지는 내용.
 *
 * - 끝 표시(`[END]`, `[끝]`)가 다음 부르기나 예약·신호 줄보다 먼저 나오면 그 줄까지가
 *   내용이다. 사이의 빈 줄도 내용에 든다 — 여러 문단을 한 번에 맡길 때 쓴다.
 * - 끝 표시가 없으면 빈 줄, 다음 부르기(`@…`), 예약·신호·작업 줄에서 끝난다.
 *
 * 그래서 "어디까지가 그 대상에게 가는 말인가" 가 늘 분명하다.
 */
export function readCallBody(lines: string[], start: number, lead = ''): { body: string[]; end: number } {
  for (let index = start; index < lines.length; index += 1) {
    if (CALL_END_TAIL.test(lines[index])) {
      const body = lines.slice(start, index + 1);
      body[body.length - 1] = body[body.length - 1].replace(CALL_END_TAIL, '');
      while (body.length > 0 && !body[body.length - 1].trim()) body.pop();
      return { body, end: index };
    }
    if (isBlockStop(lines[index])) break;
  }
  const body: string[] = [];
  let index = start;
  for (;;) {
    while (index < lines.length && lines[index].trim() && !isBlockStop(lines[index])) {
      body.push(lines[index]);
      index += 1;
    }
    // "바뀐 것은 다음과 같습니다." 처럼 뒤를 예고하고 끝난 문단이면, 빈 줄 너머의 다음
    // 문단(대개 목록)까지가 내용이다. 여기서 끊으면 받는 쪽에 머리말만 간다.
    const last = (body.length > 0 ? body[body.length - 1] : lead).trim();
    if (!LEADS_INTO_NEXT.test(last) || index >= lines.length || lines[index].trim()) break;
    let next = index;
    while (next < lines.length && !lines[next].trim()) next += 1;
    if (next >= lines.length || isBlockStop(lines[next])) break;
    body.push(...lines.slice(index, next));
    index = next;
  }
  return { body, end: index - 1 };
}

/**
 * 내용이 끝나는 줄: 다음 예약·신호·작업 줄, 다음 부르기(`@…`), 그리고 표시만 있는 줄
 * (`[DONE]`, `[PASS]` 같은 룸의 넘김 표시). 표시가 신호 내용에 딸려 가면 안 된다.
 */
function isBlockStop(line: string): boolean {
  return BRACKET_LINE_START.test(line) || CALL_LINE_START.test(line) || MARKER_ONLY_LINE.test(line);
}
const MARKER_ONLY_LINE = /^\s*[*_`]*\[[^\]\s]{1,20}\][*_`]*\s*$/u;

/** 뒤에 이어질 내용을 예고하며 끝나는 줄: `…:`, `다음과 같습니다.`, `as follows`. */
const LEADS_INTO_NEXT = /(?:[:：]|(?:다음|아래)과?\s*같(?:습니다|다|아요)[.。]?|as follows[.:]?)[*_`]*$/iu;

export type CallBlock = {
  /** `@` 를 뗀 대상들. 한 줄에 여럿을 부르면 모두 같은 내용을 받는다. */
  targets: string[];
  task: string;
};

/**
 * 답에서 부르기 블록을 읽는다. 줄 맨 앞의 `@대상` 이 부르기이고, 그 줄의 나머지와
 * 아래 내용(`readCallBody`)이 그 대상들에게 가는 말이다.
 *
 * 이름만 적은 줄(`@A @B`)에 내용이 없으면 부르기가 아니라 넘김이다 — 룸의 마지막 줄
 * 넘김이 그 모양이다. 이름 뒤에 붙여 쓴 말(`@리오의 결과`)은 대상이 아니다.
 */
export function parseCallBlocks(text: string): CallBlock[] {
  const lines = linesOutsideCode(text);
  const blocks: CallBlock[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const block = readCallBlockAt(lines, index);
    if (!block) continue;
    index = block.end;
    blocks.push({ targets: block.targets, task: block.task });
  }
  return blocks;
}

/** `lines[index]` 가 부르기 줄이면 그 블록을 읽는다. `end` 는 블록의 마지막 줄 자리다. */
function readCallBlockAt(lines: string[], index: number): (CallBlock & { end: number }) | null {
  const head = CALL_HEAD.exec(lines[index]);
  if (!head) return null;
  const raw = [...head[1].matchAll(new RegExp(CALL_TARGET, 'giu'))].map((match) => match[0].slice(1));
  const targets = raw
    .map((target, position) => {
      let cleaned = target.replace(/[*_`]+$/u, '').trim();
      // `@A와 @B` — 뒤에 대상이 더 있으면 이름 끝의 이음말은 이름이 아니다.
      if (position < raw.length - 1) cleaned = cleaned.replace(/(?:와|과|랑|이랑|및)$/u, '');
      return cleaned;
    })
    .filter(Boolean);
  if (targets.length === 0) return null;
  let first = (head[2] ?? '').trim();
  let body: string[] = [];
  let end = index;
  if (CALL_END_TAIL.test(first)) {
    // 한 줄로 끝낸 부르기: `@C 이어서 해 주세요 [END]`
    first = first.replace(CALL_END_TAIL, '').trim();
  } else {
    const read = readCallBody(lines, index + 1);
    body = read.body;
    end = Math.max(index, read.end);
  }
  const task = [first, ...body].join('\n').replace(/^\s*\n|\n\s*$/gu, '').trim();
  // 이름만 적은 줄은 넘김이다. 끝 표시까지 읽었더라도 내용이 없으면 부르기가 아니다.
  if (!task) return null;
  return { targets, task, end };
}

/** 대화의 짧은 주소. id 뒤쪽 8자리다 — Codex 의 id 는 앞쪽이 시각이라 비슷한 때 만든 대화끼리 겹친다. */
export function shortSessionId(sessionId: string): string {
  return sessionId.replace(/-/g, '').slice(-8).toLowerCase();
}

/** AI 에게 자기 대화의 주소를 알려 주는 줄. 룸이면 룸의 주소다. */
export function buildSelfAddressLine(address: string, isRoom = false): string {
  return isRoom
    ? `This room's own address is "#${address}". A conversation outside the room reaches this room with "[신호 @#${address}] <message>"; signals you send already carry it, so the other side can answer back.`
    : `This conversation's own address is "#${address}". Others reach it with "[신호 @#${address}] <message>"; signals you send already carry it, so the other side can answer back.`;
}

/**
 * AI 에게 알려 주는 "다른 대화로 신호 보내기" 쓰는 법.
 *
 * 실행이 끝나면 앱(scheduled-messages 의 session-signals)이 답에서 이 줄을 읽어
 * 대상 대화 앞으로 건다. Claude 는 시스템 프롬프트 뒤에, Codex 는 developer
 * instructions 로 받는다.
 */
export const APP_SIGNAL_PROMPT = [
  '## Signals to other conversations (this app)',
  'To wake another conversation in this app (same project or another) and hand it a message, put a line in your reply: "[신호 @<target>] <message>". For a later time: "[예약 14:50 @<target>] <message>".',
  '<target> is the conversation title, "<project folder>/<title>" when titles clash, or its address like "#1a2b3c4d" (the app shows it next to each conversation title; the user may hand it to you as "@#1a2b3c4d"). A room is reached through its own conversation and goes to the room host; room participants cannot be targeted.',
  'Put the whole message on one signal: the text after the bracket plus the lines right below it, up to the next blank line. A line ending with ":" or "다음과 같습니다" also carries the list after the blank line. For several paragraphs, end the message with a line "[END]". Lines to the same target in one reply are joined into one message, so write a self-contained message (what you need, and what to report back).',
  'Simplest form: start a line with "@#1a2b3c4d <message>" (the target\'s address; "@1a2b3c4d" without "#" works too). That line and the lines right below it up to the next blank line are the message — only that part goes to that conversation, right away (not a schedule). For a message with blank lines, end it with a line "[END]"; everything up to it is the message. "@#1a2b3c4d, @#5e6f7a8b <message>" sends the same message to each. The user may point at a conversation as "@<project> · <title>(#1a2b3c4d)" (picked in the input box); you can call it the same way, or use the "#1a2b3c4d" inside the parentheses. Do not start a line with "@#…" unless you mean to send it.',
  'The other conversation receives the message with who sent it. When it finishes that work, its final answer comes back to you automatically as a "[회신]" message — no need to ask for a reply or schedule a check-back. If the target cannot be found, you get a message back listing likely conversations; resend to one of them.',
  'When you receive a "[신호]" message, just do the work and put the result (what you did, conclusion, open issues) in your final answer; it is sent back to the sender automatically. A "[회신]" message is an answer to work you handed off; it is not sent back again.',
  'Send a signal only when the user asked for it or the work clearly belongs to that other conversation, and say in plain words what you sent.',
  'If you have the ai_cli_signal tools, use them instead of reply lines — they act right away, mid-task: signal_whoami (your own address), signal_targets (find a conversation by title/folder/address), signal_send (deliver now; a busy target gets it when it is free or when it checks its inbox), signal_inbox (receive replies addressed to you, waiting up to 120 s). Typical flow: signal_targets → signal_send → keep working or signal_inbox to wait for the answer. Signals you pick up with signal_inbox are not delivered again as a new message.',
].join('\n');

/** 차트를 언제 쓸지. 설정 화면(차트)의 빈도 선택과 짝이다. */
const DIAGRAM_USAGE = {
  less: 'Draw one only when the user asks for a picture or diagram.',
  normal: 'Draw one when the answer explains how several parts connect, steps in order, states, a schedule or a data model, and the picture replaces a long explanation.',
  more: 'Draw one whenever the answer explains a structure, flow, order, schedule or relationship, even if the user did not ask for a picture.',
} as const;

const CHART_USAGE = {
  less: 'Use one only when the user asks for a chart or graph, or when the numbers are the whole point and hard to follow in prose. Otherwise write text.',
  normal: 'Use one when the answer turns on comparing about 3 or more numbers or on a trend. Do not use one for a couple of numbers or plain text.',
  more: 'Use one whenever the answer contains 3 or more comparable numbers, a trend, a ranking or shares of a whole, even if the user did not ask for a chart. Several charts in one answer are fine when each shows something different.',
} as const;

/**
 * AI 에게 알려 주는 차트 쓰는 법. 화면(src/modules/charts)이 ```chart 블록의 JSON 을
 * 읽어 그린다. 매 대화에 붙으므로 짧게 둔다.
 *
 * 꺼져 있을 때도 한 줄을 준다. 앞선 답에 차트가 남아 있으면 AI 가 그것을 따라 쓰기 때문이다.
 */
export function buildChartPrompt(usage: 'off' | keyof typeof CHART_USAGE): string {
  if (usage === 'off') {
    return [
      '## Charts (this app)',
      'The user turned charts off. Do not write "chart" blocks or mermaid data charts (pie, xychart), even if earlier answers in this conversation have them; use prose or a markdown table for numbers.',
    ].join('\n');
  }
  return [
    '## Charts (this app)',
    'This app draws a fenced block with the language "chart" as an interactive chart. Body: one JSON object, keys in this order:',
    '{"type":"bar","title":"월별 매출","unit":"만원","labels":["1월","2월"],"series":[{"name":"2026년","data":[120,150]}]}',
    'type: "bar" (compare), "line" (trend over time), "area" (volume over time), "pie" (parts of one whole, one series, at most 6 slices). Options for bar: "stacked":true, "horizontal":true (long labels or rankings). Each data array matches labels in length; numbers only, null for missing. At most 8 series, all in the same unit; use separate charts for different units.',
    CHART_USAGE[usage],
    'Only chart real numbers you have; never invent data. Still state the conclusion in prose.',
    '',
    '## Diagrams (this app)',
    'This app draws a fenced block with the language "mermaid" as a picture: flowchart (structure, flow), sequenceDiagram (who calls whom), stateDiagram-v2 (states), gantt (schedule), erDiagram (data model), mindmap (ideas).',
    DIAGRAM_USAGE[usage],
    "Keep it to about 12 nodes with short labels in the user's language, and wrap labels that contain punctuation in double quotes. Never draw diagrams with ASCII characters.",
  ].join('\n');
}

/** Codex 에게 주는 앱 예약·신호 쓰는 법. Claude 쪽 안내 가운데 공통인 부분이다. 차트 안내는 설정에 따라 달라 런타임이 붙인다. */
export const CODEX_APP_PROMPT = [
  '# Scheduling (this app)',
  'To do something later (at a time, or after a delay), do not use sleep/polling loops.',
  'Instead put a line in your reply: "[예약 14:50] <what to do>". The app sends <what to do> back to this conversation at that time.',
  'Time forms: "14:50", "2026-11-03 14:50", "+10분", "+2시간" (server local time). To cancel one, write "[예약취소 #<id>]" with the id shown in the app\'s schedule list.',
  'Only write the line when you mean to schedule; say in plain words what you scheduled.',
  '',
  APP_SIGNAL_PROMPT,
].join('\n');

/**
 * 글 끝에 붙여 보내는 앱 안내 블록. 이어가는 Codex 대화는 developer instructions
 * 를 새로 받지 않아(처음 만들 때의 것만 남는다), 이 기능이 생기기 전에 만든 대화는
 * 예약·신호 쓰는 법을 모른다. 그래서 서버가 뜬 뒤 그 대화의 첫 글 끝에 한 번 붙인다.
 * 기록을 보일 때는 `stripAppInstructions` 로 뗀다.
 */
const APP_INSTRUCTIONS_PATTERN = /\s*<app_instructions>[\s\S]*?<\/app_instructions>\s*/g;

export function appendAppInstructions(prompt: string, instructions: string): string {
  return `${prompt}\n\n<app_instructions>\nApp instructions for this conversation (not part of the user's message; do not mention this block):\n${instructions}\n</app_instructions>`;
}

export function stripAppInstructions(text: string): string {
  if (typeof text !== 'string' || !text.includes('<app_instructions>')) {
    return text;
  }
  return text.replace(APP_INSTRUCTIONS_PATTERN, '\n').trim();
}
