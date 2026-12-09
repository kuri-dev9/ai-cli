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
  for (const line of text.split('\n')) {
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
  for (const match of text.matchAll(SCHEDULE_CANCEL_LINE)) {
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
  for (const line of text.split('\n')) {
    const match = SIGNAL_LINE.exec(line);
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
    const task = match[3].trim();
    if (!task) continue;
    if (signals.some((signal) => signal.task === task && signal.target === target && signal.at.getTime() === at.getTime())) continue;
    signals.push({ at, task, target });
    if (signals.length >= MAX_SIGNALS_PER_REPLY) break;
  }
  return signals;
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
  'The other conversation receives the message with who sent it and how to answer back the same way. If the target cannot be found, the failure shows in this conversation\'s schedule list.',
  'Send a signal only when the user asked for it or the work clearly belongs to that other conversation, and say in plain words what you sent.',
].join('\n');

/** Codex 에게 주는 앱 예약·신호 쓰는 법. Claude 쪽 안내 가운데 공통인 부분이다. */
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
