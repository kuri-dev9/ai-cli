import { parseCallBlocks, parseScheduleLines, shortScheduleId } from '@/shared/schedule-time.js';
import type { RoomMessage, RoomParticipant, RoomTask } from '@/shared/types.js';

// 예약 읽기는 `/예약` 명령·일반 대화와 같이 쓴다. 턴 엔진과 테스트가 이 모듈에서 부르므로 다시 내보낸다.
export { parseScheduleCancels, parseScheduleTime, shortScheduleId } from '@/shared/schedule-time.js';

/**
 * 룸 턴에 보낼 프롬프트를 만들고, 돌아온 답에서 "다음은 누구"를 읽는다.
 *
 * 전부 순수 함수다. 턴 엔진이 쓰고, 테스트가 그대로 부른다.
 */

/** 답의 끝에서 넘김 표시를 찾을 줄 수. 끝맺음 뒤에 한두 줄 덧붙이는 일이 흔하다. */
const HANDOFF_TAIL_LINES = 3;

/** 새로 들어온 참가자에게 넘기는 룸 대화 수. 그보다 앞은 생략한다. */
const MAX_DELTA_MESSAGES = 30;

/**
 * 한 메시지를 프롬프트에 옮길 때의 최대 길이. 긴 답 하나가 프롬프트를 다 먹지
 * 않게 하되, 보고의 끝부분(확인 목록 같은 결론)이 잘리지 않을 만큼은 넉넉히 둔다.
 * 넘치면 원문 파일 경로를 함께 적어 참가자가 나머지를 직접 읽게 한다.
 */
export const MAX_MESSAGE_CHARS = 16000;

export const ROOM_DONE_MARKER = '[DONE]';
export const ROOM_PASS_MARKER = '[PASS]';

/** 의견 한 번의 길이. 의견은 일이 아니라 덧붙임이라 짧아야 다음 차례를 늦추지 않는다. */
const COMMENT_MAX_LINES = 5;

/** `@이름` 으로 부를 수 있는 이름인지. 공백·`@`·대괄호는 멘션을 깨뜨린다. */
export function isValidRoomDisplayName(name: string): boolean {
  return /^[^\s@[\]]{1,24}$/u.test(name);
}

function describeSpeaker(speaker: string, participants: RoomParticipant[]): string {
  if (speaker === 'user') {
    return '사용자';
  }
  const participant = participants.find((candidate) => candidate.participantId === speaker);
  return participant ? `${participant.displayName}(${participant.roleName})` : '알 수 없는 참가자';
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n…(생략)` : text;
}

/**
 * 룸 메시지를 프롬프트에 옮긴다. 넘치면 몇 자 중 몇 자를 옮겼는지와, 원문을 남긴
 * 파일이 있으면 그 경로를 적는다 — 예전에는 "…(생략)" 만 붙어 보고의 끝부분이
 * 받는 쪽에서 아예 사라졌다.
 */
function clipMessage(text: string, fullTextPath: string | null): string {
  if (text.length <= MAX_MESSAGE_CHARS) return text;
  const where = fullTextPath ? ` 나머지는 원문 파일에서 읽으세요: ${fullTextPath}` : '';
  return `${text.slice(0, MAX_MESSAGE_CHARS)}\n…(${text.length}자 중 앞 ${MAX_MESSAGE_CHARS}자만 옮겼습니다.${where})`;
}

/** 짧은 알림의 참가자 목록에 붙이는 상태. 대기 멤버는 부르면 들어온다. */
function describeStatus(participant: RoomParticipant): string {
  if (participant.status === 'standby') return ', 대기';
  if (participant.status === 'summoned') return ', 불려 와 일하는 중';
  return '';
}

/**
 * 역할 안내. 처음 차례에 붙이고, 사용자가 누군가의 이름·역할·성향을 고친
 * 뒤에도 다시 붙인다. 세션은 첫 차례에 들은 역할을 기억할 뿐이라, 다시 보내지
 * 않으면 고친 내용이 영영 닿지 않는다.
 *
 * 그 사이 차례에는 짧은 알림(`buildReminder`)만 붙는다.
 */
export function buildRoleBrief(
  me: RoomParticipant,
  participants: RoomParticipant[],
  reason: 'first' | 'changed' = 'first',
  standby: RoomParticipant[] = [],
): string {
  const others = participants
    .filter((participant) => participant.participantId !== me.participantId)
    .map((participant) => `- @${participant.displayName}: ${participant.roleName} (${participant.provider})`)
    .join('\n');
  const callable = standby
    .filter((participant) => participant.participantId !== me.participantId)
    .map((participant) => `- @${participant.displayName}: ${participant.roleName} (${participant.provider})`)
    .join('\n');
  const rolePrompt = me.rolePrompt.trim() ? `\n역할 설명: ${me.rolePrompt.trim()}` : '';
  const persona = me.persona.trim() ? `\n성향: ${me.persona.trim()}` : '';
  const changedNotice = reason === 'changed'
    ? '[바뀜] 사용자가 룸의 참가자 설정(이름·역할·성향)을 고쳤습니다. 아래가 지금의 이름과 역할입니다. 이름이 바뀌어도 당신은 같은 참가자이고, 하던 일·맡은 일·승인 기다리던 계획은 그대로 이어 가세요.\n\n'
    : '';

  return [
    `${changedNotice}[팀 룸] 당신은 이 룸의 참가자 "@${me.displayName}" 입니다. 역할: ${me.roleName}.${rolePrompt}${persona}`,
    '',
    '지금 룸에 있는 참가자:',
    others || '- (아직 없음)',
    '- 사용자: 룸의 주인. 언제든 끼어들어 방향을 바꿉니다.',
    ...(callable
      ? [
        '',
        '부를 수 있는 멤버 (아직 룸에 없습니다. `@이름` 으로 부르면 그때 들어와 답합니다):',
        callable,
      ]
      : []),
    '',
    '규칙:',
    '- 당신의 역할 범위에서 일하세요. 다른 참가자의 일을 대신하지 말고, 필요하면 그 참가자에게 요청하세요.',
    '- 같은 폴더를 씁니다. 여럿이 동시에 일할 때 파일을 고칠 수 있는 건 맡은 일에 "수정"이 붙은 한 명뿐입니다. 다른 참가자가 고친 파일은 다시 읽고 이어서 작업하세요.',
    '- 답은 다른 참가자가 읽고 이어받기 쉽게, 한 일과 결론을 요약해 쓰세요.',
    '- 사용자의 지시가 다른 참가자의 의견보다 우선합니다.',
    `- 답의 마지막 줄에는 반드시 다음 중 하나만 쓰세요: "@이름"(그 참가자에게 넘김), "${ROOM_PASS_MARKER}"(덧붙일 말 없음), "${ROOM_DONE_MARKER}"(작업이 끝나 사용자 확인이 필요함).`,
    `- 여럿에게 동시에 물으려면 마지막 줄에 이름만 "@이름 @이름" 처럼 함께 적으세요. 모두 동시에 답하고(파일은 고치지 않습니다), 답이 모이면 당신에게 차례가 돌아옵니다.`,
    `- ${CALL_RULE}`,
    `- ${SCHEDULE_RULE}`,
    `- ${SIGNAL_RULE}`,
    '- 백그라운드 작업(Monitor, 백그라운드 셸)을 걸고 차례를 끝내면, 작업이 끝났을 때 그 보고가 당신의 답으로 룸에 이어 올라갑니다. 한 차례 안에 끝낼 수 있는 일은 끝까지 기다렸다가 결과와 함께 답하세요.',
  ].join('\n');
}

/**
 * 기다려야 하는 일의 규칙. `sleep` 이나 폴링 반복문으로 차례를 붙잡고 있으면 룸
 * 전체가 그동안 "답하는 중" 으로 멈추고, 명령 하나가 10분에서 끊겨 다시 걸기를
 * 되풀이한다. 그래서 예약 줄을 남기고 차례를 끝내게 한다.
 */
const SCHEDULE_RULE = '나중에 할 일(장애가 끝난 뒤 분석 등)은 sleep·폴링 반복문으로 기다리지 마세요. 답에 "[예약 14:50] 할 일" 줄을 남기고 차례를 끝내면, 그 시각에 그 글이 룸 메시지로 다시 와 차례가 시작됩니다. 시각은 "14:50", "2026-11-02 14:50", "+20분", "+2시간" 으로 쓰고, 할 일에 "@이름" 이 없으면 당신에게 옵니다. 그때 아직 이르면 다시 예약하세요. 이미 걸린 예약은 다시 적지 말고, 필요 없어진 예약은 "[예약취소 #번호]" 줄로 지우세요(바꾸려면 지우고 새로 거세요).';

/**
 * 부르기 규칙. 줄 맨 앞의 `@` 가 부르기이고, 빈 줄까지가 그 대상에게 가는 내용이다.
 * 룸 참가자든 룸 밖의 대화든 같은 모양이라, 누구에게 무엇이 가는지가 늘 분명하다.
 */
const CALL_RULE = '누구에게 일을 맡길 때는 줄 맨 앞에 "@이름 할 일" 을 쓰세요. 그 줄부터 빈 줄 전까지가 그 참가자에게 가는 내용이고, 그 내용만 그 참가자에게 갑니다(여러 줄이어도 됩니다). 빈 줄이 낀 여러 문단을 맡길 때는 내용 끝에 "[END]" 한 줄을 두면 거기까지가 내용입니다. 한 줄에 "@이름1, @이름2 할 일" 처럼 여럿을 적으면 모두 같은 내용을 받습니다. 여럿을 각각 부를 수 있고, 분담 모드면 동시에, 아니면 적은 순서대로 하며, 모두 끝나면 당신에게 차례가 돌아와 정리합니다. 룸 밖의 다른 대화는 같은 모양으로 "@#번호 할 일"("#" 없이 "@1a2b3c4d" 도 됩니다. 사용자가 고른 대화는 "@프로젝트 · 제목(#번호) 할 일")을 쓰면 바로 갑니다. 다른 사람의 말을 언급할 때는 "@이름" 으로 줄을 시작하지 마세요 — 줄 맨 앞의 "@" 는 부르기입니다.';

/**
 * 룸 밖의 대화를 부르는 규칙. "@이름" 은 룸 안의 참가자만 부르므로, 다른 폴더의
 * 대화나 룸에 없는 대화는 신호 줄로 부른다. 답은 신호로 룸에 돌아온다.
 */
const SIGNAL_RULE = '룸 밖의 다른 대화(다른 폴더의 대화 포함)는 위의 "@#번호 할 일" 로 부르거나, "[신호 @대상] 할 일" 줄로 부릅니다(나중이면 "[예약 14:50 @대상] 할 일"). 신호도 그 줄과 바로 아래 줄들이 빈 줄 전까지 내용이고, 빈 줄이 낀 여러 문단은 끝에 "[END]" 한 줄을 두세요. 대상은 그 대화의 "#번호"(대화 머리글의 주소)가 가장 확실하고, 제목이나 "프로젝트폴더/제목" 도 됩니다. 사용자가 입력창에서 고른 대화는 "@프로젝트 · 제목(#번호)" 로 들어옵니다. 그 대화가 일을 마치면 마지막 답이 "[회신]" 으로 이 룸에 자동으로 올라오므로, 확인 예약을 따로 걸지 마세요. ai_cli_signal 도구(signal_targets, signal_send, signal_inbox)가 있으면 줄 대신 그것으로 바로 보내고 답을 기다릴 수 있습니다. 룸 안의 참가자는 지금처럼 "@이름" 으로 부르세요. 룸 자신에게 거는 예약에는 대상을 붙이지 않습니다("[예약 14:50] 할 일").';

/**
 * 이 룸에 걸린 예약. 참가자가 이미 걸린 것을 또 걸거나, 지울 것을 지우지 못하던
 * 것은 무엇이 걸려 있는지 몰랐기 때문이다. 매 차례 붙인다.
 */
export function buildScheduleSection(
  schedules: Array<{ id: string; at: Date; content: string }>,
  now: Date,
): string | null {
  if (schedules.length === 0) return null;
  const lines = schedules.map((schedule) => {
    const sameDay = schedule.at.toDateString() === now.toDateString();
    const pad = (value: number) => String(value).padStart(2, '0');
    const time = `${pad(schedule.at.getHours())}:${pad(schedule.at.getMinutes())}`;
    const when = sameDay ? time : `${schedule.at.getMonth() + 1}/${schedule.at.getDate()} ${time}`;
    return `- #${shortScheduleId(schedule.id)} ${when} ${clip(schedule.content.replace(/\s+/g, ' '), 160)}`;
  });
  return [
    `[걸린 예약 ${schedules.length}개] 다시 적지 마세요. 필요 없어진 것은 "[예약취소 #번호]" 로 지우세요.`,
    ...lines,
  ].join('\n');
}

/**
 * 답에서 예약 줄을 읽는다(읽는 규칙은 `/예약`·일반 대화와 같다). 할 일에
 * `@이름` 이 없으면 적은 참가자 자신에게 돌아오도록 이름을 붙인다.
 */
export function parseSchedules(
  text: string,
  me: Pick<RoomParticipant, 'displayName'>,
  now: Date,
  roster: Array<Pick<RoomParticipant, 'displayName'>> = [],
): Array<{ at: Date; content: string }> {
  const names = [me, ...roster].map((participant) => participant.displayName);
  return parseScheduleLines(text, now).map(({ at, task }) => {
    // "에스터: 할 일", "@에스터: 할 일" 처럼 받을 사람을 앞에 적는 일이 흔하다.
    // 그 이름을 멘션으로 바꾼다. 그대로 두면 "@에스터 에스터: …" 가 되었다.
    const lead = /^@?([^\s:：@]+)\s*[:：]\s*(.+)$/su.exec(task);
    if (lead && names.some((name) => name.toLowerCase() === lead[1].toLowerCase())) {
      return { at, content: `@${lead[1]} ${lead[2].trim()}` };
    }
    // 아는 참가자를 부르는 멘션이 없으면 적은 참가자 자신에게 돌아온다.
    // 명단을 받지 못했으면 멘션이 있는지만 본다.
    const mentionsKnown = roster.length === 0
      ? task.includes('@')
      : names.some((name) => task.toLowerCase().includes(`@${name.toLowerCase()}`));
    return { at, content: mentionsKnown ? task : `@${me.displayName} ${task}` };
  });
}

function buildReminder(me: RoomParticipant, participants: RoomParticipant[], standby: RoomParticipant[] = []): string {
  // 명단은 그 사이에 바뀔 수 있어 짧은 알림에도 함께 적는다. 부를 상대를 모르면
  // 부르지 못한다. 대기 멤버만 적으면 지금 일하는 참가자가 목록에서 사라져,
  // 받는 쪽은 그 참가자가 끊긴 것인지 일하는 중인지 알 수 없었다. 모두 적고 상태를 붙인다.
  const seen = new Set<string>();
  const callable = [...participants, ...standby]
    .filter((participant) => {
      if (participant.participantId === me.participantId || seen.has(participant.participantId)) return false;
      seen.add(participant.participantId);
      return true;
    })
    .map((participant) => `@${participant.displayName}(${participant.roleName}${describeStatus(participant)})`)
    .join(', ');
  const callableLine = callable ? `\n부를 수 있는 참가자: ${callable}` : '';
  // 예약 규칙은 짧게라도 매번 붙인다. 이 규칙이 생기기 전에 역할 안내를 받은 세션도 알아야 한다.
  return `[팀 룸] 당신은 "@${me.displayName}"(${me.roleName}) 입니다. 마지막 줄에 "@이름", "${ROOM_PASS_MARKER}", "${ROOM_DONE_MARKER}" 중 하나를 쓰세요. 기다릴 일은 sleep 대신 "[예약 14:50] 할 일" 줄로 남기세요. 일을 맡길 때는 줄 맨 앞에 "@이름 할 일"(룸 밖 대화는 "@#번호 할 일")을 쓰고, 빈 줄(또는 "[END]" 줄)까지가 그 대상에게 가는 내용입니다. "@이름1, @이름2" 처럼 여럿을 적으면 같은 내용을 함께 받습니다.${me.isHost ? STOP_REMINDER : ''}${callableLine}`;
}

/**
 * 이번 차례에 무엇을 하는지. 보통의 차례(`turn`) 외에, 일을 나눌 수 있는 첫
 * 차례(`plan`), 맡은 일(`task`), 남의 답에 대한 의견(`comment`), 맡긴 일의
 * 결과를 모으는 정리(`summary`)가 있다.
 */
export type RoomTurnMode =
  | { kind: 'turn' }
  | { kind: 'plan' }
  /** `inOrder` 면 부른 참가자들이 한 명씩 차례로 한다(분담 모드가 아닐 때). */
  | { kind: 'task'; task: RoomTask; leadName: string; inOrder?: boolean }
  | { kind: 'comment'; onName: string }
  | { kind: 'called'; byName: string | null; withNames: string[] }
  | { kind: 'summary' }
  /** 서버 재시작으로 끊긴 자기 차례를 마저 한다. */
  | { kind: 'continue' }
  /** 서버 재시작으로 끊긴 라운드를 방장이 이어 받는다. */
  | { kind: 'resumed' };

function buildModeInstructions(mode: RoomTurnMode, others: RoomParticipant[]): string | null {
  switch (mode.kind) {
    case 'plan':
      return [
        '[분담] 이 요청을 참가자들과 나눠서 할 수 있습니다. 혼자 하는 편이 빠른 작은 일이면 나누지 말고 바로 하세요.',
        '나눌 때는 줄 맨 앞에 "@이름 할 일" 을 적습니다. 빈 줄까지가 그 참가자에게 가는 내용입니다.',
        '파일을 고쳐야 하는 일은 "[작업 @이름 수정] 할 일" 로 적습니다. 수정은 한 명에게만 맡기세요. 나머지는 읽기·조사만 합니다.',
        `맡길 수 있는 참가자: ${others.map((participant) => `@${participant.displayName}(${participant.roleName})`).join(', ') || '(없음)'}, 그리고 당신 자신.`,
        '맡긴 일은 동시에 진행되고, 모두 끝나면 결과를 모아 당신에게 다시 차례가 옵니다. 일을 나눴다면 마지막 줄의 넘김 표시는 쓰지 않아도 됩니다.',
      ].join('\n');
    case 'task':
      return [
        `[맡은 일] @${mode.leadName} 가 맡긴 일입니다: ${mode.task.text}`,
        mode.task.canEdit
          ? '파일 수정: 당신이 이번 분담의 수정 담당입니다. 필요한 파일을 고쳐도 됩니다.'
          : '파일 수정: 불가. 읽기·조사만 하세요. 고칠 게 보이면 무엇을 어떻게 고칠지 제안만 하세요.',
        mode.inOrder
          ? `맡은 일만 하고, 한 일과 결과를 요약해 보고하세요. 넘김 표시는 쓰지 마세요 — 끝나면 @${mode.leadName} 에게 돌아갑니다.`
          : '다른 참가자도 지금 동시에 자기 일을 하고 있습니다. 맡은 일만 하고, 한 일과 결과를 요약해 보고하세요. 넘김 표시는 쓰지 마세요.',
      ].join('\n');
    case 'comment':
      return [
        `[의견] 방금 @${mode.onName} 의 답이 올라왔습니다. 당신의 역할에서 보탤 의견, 우려, 다른 방법이 있으면 ${COMMENT_MAX_LINES}줄 이내로 쓰세요.`,
        `보탤 말이 없으면 "${ROOM_PASS_MARKER}" 한 줄만 쓰세요. 이번에는 파일을 고치거나 긴 작업을 하지 마세요.`,
      ].join('\n');
    case 'called': {
      const by = mode.byName ? `@${mode.byName}` : '사용자';
      const together = mode.withNames.length ? `함께 불린 참가자(${mode.withNames.map((name) => `@${name}`).join(', ')})도 지금 동시에 답합니다. ` : '';
      return [
        `[동시 호출] ${by} 가 여러 참가자를 함께 불렀습니다. ${together}부른 내용에 당신의 역할에서 답하세요.`,
        `파일 수정: 불가. 여럿이 동시에 돌므로 읽기·조사만 하세요. 넘김 표시는 쓰지 마세요${mode.byName ? ` — 답이 모이면 @${mode.byName} 에게 돌아갑니다` : ''}.`,
      ].join('\n');
    }
    case 'continue':
      return [
        '[이어서] 서버가 다시 시작되면서 당신의 차례가 중간에 끊겼습니다. 당신 세션의 기록을 확인하고 하던 일을 마무리하세요.',
        '끝나면 한 일과 결과를 요약해 보고하세요. 넘김 표시는 쓰지 마세요 — 이어서 진행하는 것은 방장의 몫입니다.',
      ].join('\n');
    case 'resumed':
      return [
        '[재시작] 서버가 다시 시작되면서 이번 라운드가 중간에 끊겼다가 이어집니다. 끊겼던 참가자들이 마무리한 답이 위에 있습니다.',
        '당신의 차례도 끊겼다면 당신 세션의 기록을 확인하고 하던 일을 마저 하세요. 그런 다음 룸 기록을 보고 원래 하던 흐름대로 이어서 진행하세요.',
      ].join('\n');
    case 'summary':
      return [
        '[정리] 맡긴 일이나 함께 부른 참가자의 답이 모두 모였습니다. 결과를 모아 정리하세요.',
        '더 맡길 일이 있으면 다시 줄 맨 앞에 "@이름 할 일" 로 맡기고, 끝났으면 마지막 줄에 넘김 표시를 쓰세요.',
      ].join('\n');
    default:
      return null;
  }
}

/**
 * 이번 라운드가 어디쯤인지. 사용자 글 하나에 참가자끼리 주고받을 수 있는 자동
 * 턴은 정해져 있고, 사용자가 도는 중에 늘리거나 줄일 수 있다. 참가자가 그
 * 숫자를 모르면 마지막 턴에도 다음 사람에게 넘겨, 일이 넘김 표시만 남긴 채
 * 끊긴다.
 *
 * 맡은 일과 의견 차례는 넘김 표시를 쓰지 않으므로 마무리 안내는 붙이지 않는다.
 */
function buildTurnBudget(turn: { count: number; max: number }, mode: RoomTurnMode): string {
  const remaining = Math.max(0, turn.max - turn.count);
  const lines = [`[턴 ${turn.count}/${turn.max}] 이번 라운드에 남은 자동 턴: ${remaining}. 사용자가 도중에 늘리거나 줄일 수 있으니 이 숫자를 따르세요.`];
  const writesHandoff = mode.kind === 'turn' || mode.kind === 'plan' || mode.kind === 'summary' || mode.kind === 'resumed';
  if (remaining === 0 && writesHandoff) {
    lines.push(`이번이 마지막 턴입니다. 다른 참가자에게 넘겨도 이어지지 않으니, 지금까지를 정리하고 마지막 줄에 "${ROOM_DONE_MARKER}" 를 쓰세요.`);
  }
  return lines.join('\n');
}

/**
 * 방장 주도 룸의 진행 방식. 방장이 부른 참가자만 답하고, 그 답은 방장에게
 * 돌아간다. 설정은 도중에 바뀔 수 있어 역할 안내가 아니라 매 차례 붙인다.
 */
function buildHostLedNotice(me: RoomParticipant, hostName: string): string {
  if (me.isHost) {
    return [
      '[방장 주도] 당신이 이 룸의 방장입니다. 다른 참가자는 당신이 "@이름" 으로 부를 때만 답합니다.',
      '부르지 않으면 차례는 넘어가지 않고 이번 라운드가 끝납니다. 부른 참가자의 답은 당신에게 돌아옵니다.',
      '여럿을 동시에 부르려면 마지막 줄에 "@이름 @이름" 처럼 이름만 함께 적으세요. 모두의 답이 모이면 당신에게 돌아옵니다.',
    ].join('\n');
  }
  return [
    `[방장 주도] 당신은 방장 @${hostName} 가 부를 때만 답합니다. 다른 참가자를 부를 수 없습니다.`,
    `방장이 부른 일이면 답을 마친 뒤 차례가 @${hostName} 에게 돌아갑니다. 사용자가 직접 불렀다면 방장에게 넘길 때만 마지막 줄에 "@${hostName}" 를 쓰세요.`,
  ].join('\n');
}

/**
 * 답에서 다른 참가자에게 맡긴 일을 읽는다. 두 가지 모양을 받는다.
 *
 * - 부르기: 줄 맨 앞의 `@이름 할 일`. 아래 줄들도 빈 줄(또는 다음 `@…`, 예약·작업
 *   줄) 전까지 그 내용이다. 그 내용만 그 참가자에게 간다 — 어디까지가 누구에게 가는
 *   말인지가 늘 분명하다. 이름만 적은 줄(`@이름`, `@이름 @이름`)은 일이 아니라 넘김이다.
 * - 작업 줄: `[작업 @이름] 할 일`, 고칠 일은 `[작업 @이름 수정] 할 일`(영문 `[TASK @name edit]`).
 *
 * 한 참가자에게 여러 번이면 하나로 합친다. 수정 담당은 처음 나온 한 명만 인정한다 —
 * 같은 폴더를 둘이 동시에 고치면 서로 덮어쓴다.
 *
 * `callText` 는 부르기를 읽을 글이다. 작업 줄은 차례 전체(`text`)에서 읽지만, 부르기는
 * 마지막 답에서만 읽는다 — 일하는 중에 남긴 "@에스터 결과를 보니…" 같은 말까지 일로
 * 읽으면 엉뚱한 사람을 부른다.
 */
export function parseAssignments(
  text: string,
  participants: RoomParticipant[],
  callText: string = text,
): Array<{ participantId: string; task: RoomTask }> {
  const byParticipant = new Map<string, RoomTask>();
  let editorId: string | null = null;
  const add = (participant: RoomParticipant, taskText: string, wantsEdit: boolean) => {
    const existing = byParticipant.get(participant.participantId);
    if (existing?.text.split('\n').includes(taskText)) return;
    const canEdit = wantsEdit && (editorId === null || editorId === participant.participantId);
    if (canEdit) editorId = participant.participantId;
    byParticipant.set(participant.participantId, {
      text: existing ? `${existing.text}\n${taskText}` : taskText,
      canEdit: Boolean(existing?.canEdit) || canEdit,
    });
  };

  const taskLine = /^\s*(?:[-*]\s*|\d+[.)]\s*)?\[(?:작업|task)\s+(@[^\]]+?)\s*\]\s*(.+)$/iu;
  for (const line of text.split('\n')) {
    const match = taskLine.exec(line);
    if (!match) continue;
    const head = match[1];
    const participant = findFirstMention(head, participants);
    if (!participant) continue;
    const rest = head.slice(1 + participant.displayName.length).trim().toLowerCase();
    add(participant, match[2].trim(), rest === '수정' || rest === 'edit');
  }

  // `@A, @B 할 일 … [END]` — 한 블록에 이름이 여럿이면 모두 같은 내용을 받는다.
  // 다른 대화의 주소(`@#4c3bd832`)는 신호 몫이라 여기서는 이름이 맞는 참가자만 받는다.
  for (const block of parseCallBlocks(callText)) {
    for (const target of block.targets) {
      const participant = participants.find((candidate) => candidate.displayName.toLowerCase() === target.toLowerCase());
      if (participant) add(participant, block.task, false);
    }
  }
  return [...byParticipant.entries()].map(([participantId, task]) => ({ participantId, task }));
}

/**
 * 새 세션으로 처음 차례를 받는 참가자에게 넘길 룸 대화.
 *
 * 룸의 지난 대화를 통째로 넘기면 세션이 시작부터 맥락이 차고, 그동안 붙은
 * 첨부까지 한꺼번에 실린다(이미지 수백 장이 실린 적도 있다). 그래서 지금
 * 오가는 대화만 준다 — 마지막 사용자 글부터다. 사용자 글이 없으면 자기를
 * 부른 마지막 글 하나만 준다.
 */
export function trimFirstTurnDelta(delta: RoomMessage[]): RoomMessage[] {
  for (let index = delta.length - 1; index >= 0; index -= 1) {
    if (delta[index].speaker === 'user') {
      return delta.slice(index);
    }
  }
  return delta.slice(-1);
}

/**
 * 한 차례에 보낼 프롬프트.
 *
 * `delta` 는 이 참가자가 아직 읽지 않은 룸 메시지다(자기 답은 빠져 있어야 한다).
 * 세션이 자기 맥락을 이어가므로 이미 본 것은 다시 보내지 않는다.
 *
 * `priorContext` 는 새로 초대된 참가자에게만 준다. 룸이 되기 전 원래 대화의
 * 마지막 부분이다.
 */
export function buildTurnPrompt(input: {
  me: RoomParticipant;
  participants: RoomParticipant[];
  delta: RoomMessage[];
  isFirstTurn: boolean;
  /** 사용자가 참가자 설정을 고쳐, 이번 차례에 역할 안내를 다시 보내야 하는지. */
  roleChanged?: boolean;
  /** 명단에서 기다리는 멤버. `@이름` 으로 부르면 들어온다. */
  standby?: RoomParticipant[];
  priorContext?: string | null;
  mode?: RoomTurnMode;
  /** 이번 라운드에서 몇 번째 자동 턴인지와 그 상한. */
  turn?: { count: number; max: number } | null;
  /** 방장 주도 룸이면 방장 이름. 아니면 null. */
  hostLed?: { hostName: string } | null;
  /** 이 룸에 걸려 있는, 아직 나가지 않은 예약. */
  schedules?: Array<{ id: string; at: Date; content: string }>;
  /**
   * 발언자 이름을 붙일 때 쓰는 전원(대기 멤버·퇴장한 참가자 포함). 지금 차례가
   * 도는 참가자만으로 찾으면, 불려 와 답하고 대기로 돌아간 멤버의 말이 "알 수 없는
   * 참가자" 로 옮겨졌다.
   */
  speakers?: RoomParticipant[];
  /** 너무 길어 잘린 메시지의 원문 파일 경로. 메시지 id 로 찾는다. */
  fullTextPaths?: Map<number, string>;
  /** 이 룸의 주소(방장 세션의 짧은 번호). 룸 밖 대화가 이 룸에 신호를 보낼 때 쓴다. */
  roomAddress?: string | null;
}): string {
  const { me, participants, isFirstTurn } = input;
  const mode = input.mode ?? { kind: 'turn' };
  const delta = input.delta.slice(-MAX_DELTA_MESSAGES);
  const omitted = input.delta.length - delta.length;

  const sections: string[] = [
    // 첫 차례가 아닌데도 안내를 다시 보내는 건 설정이 바뀌었을 때뿐이다.
    isFirstTurn || input.roleChanged
      ? buildRoleBrief(me, participants, isFirstTurn ? 'first' : 'changed', input.standby ?? [])
      : buildReminder(me, participants, input.standby ?? []),
  ];

  if (input.roomAddress) {
    sections[0] = `${sections[0]}\n이 룸의 주소: #${input.roomAddress} — 룸 밖 대화가 이 룸을 부를 때 "[신호 @#${input.roomAddress}]" 로 씁니다. 룸에서 보낸 신호에는 이 주소가 자동으로 붙어, 받은 쪽이 룸으로 답을 보냅니다.`;
  }

  if (input.priorContext?.trim()) {
    sections.push(`룸이 되기 전 원래 대화의 마지막 부분:\n${input.priorContext.trim()}`);
  }

  const speakers = [...(input.speakers ?? []), ...participants];
  const lines = delta.map(
    (message) => `[${describeSpeaker(message.speaker, speakers)}]\n${clipMessage(message.text, input.fullTextPaths?.get(message.id) ?? null)}`,
  );
  const header = isFirstTurn ? '지금 룸에서 오가는 대화:' : '지난 차례 이후 룸에 올라온 대화:';
  sections.push(
    `${header}${omitted > 0 ? ` (앞의 ${omitted}개 생략)` : ''}\n\n${lines.length ? lines.join('\n\n') : '(새 메시지 없음)'}`,
  );
  const instructions = buildModeInstructions(mode, participants.filter((participant) => participant.participantId !== me.participantId));
  if (instructions) {
    sections.push(instructions);
  }
  if (input.hostLed) {
    sections.push(buildHostLedNotice(me, input.hostLed.hostName));
  }
  const scheduleSection = buildScheduleSection(input.schedules ?? [], new Date());
  if (scheduleSection) {
    sections.push(scheduleSection);
  }
  if (input.turn) {
    sections.push(buildTurnBudget(input.turn, mode));
  }
  sections.push(`이제 @${me.displayName} 의 차례입니다.`);

  return sections.join('\n\n---\n\n');
}

export type RoomHandoff =
  | { kind: 'done' }
  | { kind: 'pass' }
  | { kind: 'mention'; participantId: string }
  | { kind: 'group'; participantIds: string[] }
  | { kind: 'none' };

/**
 * 글에서 처음 나오는 참가자 멘션.
 *
 * 이름 뒤에 조사가 붙어도 잡는다(`@빌더가 고쳐줘`). 대신 같은 자리에서 맞는
 * 이름이 여럿이면 가장 긴 것을 고른다 — 그래야 `@Claude2` 가 `@Claude` 로
 * 잡히지 않는다. `@` 앞에 글자가 붙어 있으면 메일 주소 같은 것이라 보지 않는다.
 */
export function findFirstMention(text: string, participants: RoomParticipant[]): RoomParticipant | null {
  const haystack = text.toLowerCase();
  const byLength = [...participants].sort((a, b) => b.displayName.length - a.displayName.length);

  for (let index = haystack.indexOf('@'); index >= 0; index = haystack.indexOf('@', index + 1)) {
    const before = haystack.charAt(index - 1);
    if (before && /[\p{L}\p{N}_.-]/u.test(before)) {
      continue;
    }
    const rest = haystack.slice(index + 1);
    const match = byLength.find((participant) => rest.startsWith(participant.displayName.toLowerCase()));
    if (match) {
      return match;
    }
  }
  return null;
}

/**
 * 글에 나오는 참가자 멘션을 나온 순서대로 모두 찾는다. 같은 자리에서는 긴 이름이
 * 이기고(`@Claude2` 가 `@Claude` 로 잡히지 않게), `@` 앞에 글자가 붙은 것은
 * 메일 주소 같은 것이라 건너뛴다 — `findFirstMention` 과 같은 규칙이다.
 */
function findAllMentions(text: string, participants: RoomParticipant[]): Array<{ participant: RoomParticipant; start: number; end: number }> {
  const haystack = text.toLowerCase();
  const byLength = [...participants].sort((a, b) => b.displayName.length - a.displayName.length);
  const found: Array<{ participant: RoomParticipant; start: number; end: number }> = [];
  for (let index = haystack.indexOf('@'); index >= 0; index = haystack.indexOf('@', index + 1)) {
    const before = haystack.charAt(index - 1);
    if (before && /[\p{L}\p{N}_.-]/u.test(before)) continue;
    const rest = haystack.slice(index + 1);
    const match = byLength.find((participant) => rest.startsWith(participant.displayName.toLowerCase()));
    if (match) {
      found.push({ participant: match, start: index, end: index + 1 + match.displayName.length });
    }
  }
  return found;
}

/** 겹치지 않게 모은 참가자. 처음 나온 순서를 지킨다. */
function uniqueParticipants(participants: RoomParticipant[]): RoomParticipant[] {
  const seen = new Set<string>();
  return participants.filter((participant) => {
    if (seen.has(participant.participantId)) return false;
    seen.add(participant.participantId);
    return true;
  });
}

/**
 * 한 줄에서 넘김을 읽는다. 이름만 여럿 적힌 줄(`@헤일리 @레오`, `@헤일리, @레오`)은
 * 동시 호출이다. 문장 속에 이름이 섞인 줄은 마지막 이름 한 명에게 넘긴다 —
 * "@패트릭, 확인했습니다. 다음은 @헤일리" 에서 패트릭까지 불러내면 안 된다.
 */
function readLineHandoff(line: string, others: RoomParticipant[]): RoomHandoff | null {
  const mentions = findAllMentions(line, others);
  if (mentions.length === 0) {
    return null;
  }
  let remainder = '';
  let from = 0;
  for (const mention of mentions) {
    remainder += line.slice(from, mention.start);
    from = mention.end;
  }
  remainder += line.slice(from);
  const called = uniqueParticipants(mentions.map((mention) => mention.participant));
  if (called.length > 1 && /^[\s,、·/]*$/u.test(remainder)) {
    return { kind: 'group', participantIds: called.map((participant) => participant.participantId) };
  }
  return { kind: 'mention', participantId: mentions[mentions.length - 1].participant.participantId };
}

/** 방장에게만 붙이는 한 줄. 맡긴 일을 멈추게 할 길이 없어, 사용자가 말려도 참가자는 계속 일했다. */
const STOP_REMINDER = ' 사용자가 맡긴 일을 그만두라고 하면 줄 맨 앞에 "[중지 @이름]" 을 쓰세요. 지금 일하는 그 참가자의 실행이 바로 끊깁니다.';

/**
 * 방장 답의 `[중지 @이름]`(`[stop @name]`) 줄에서 멈출 참가자 이름들을 읽는다.
 * 한 줄에 `[중지 @리오 @베라]` 처럼 여럿을 적어도 된다. 코드 블록과 인용은 건너뛴다.
 */
export function parseStopRequests(text: string): string[] {
  const names: string[] = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^[\s>*_-]*(?:\d+[.)]\s*)?[*_]*\[(?:중지|멈춤|stop)\s+((?:@[^\s\]@,]+[\s,]*)+)\]/iu.exec(line);
    if (!match) continue;
    for (const name of match[1].matchAll(/@([^\s\]@,]+)/gu)) {
      if (!names.includes(name[1])) names.push(name[1]);
    }
  }
  return names;
}

/**
 * 답의 마지막 몇 줄에서 넘김 표시를 읽는다.
 *
 * 마지막 줄부터 위로 올라가며 표시가 있는 첫 줄을 따른다. 위쪽 줄은 앞서 한
 * 이야기라 "@패트릭, 확인했습니다" 나 "@패트릭의 [PASS]만 올라왔습니다" 같은
 * 언급이 섞인다 — 그걸 넘김으로 읽어 엉뚱한 사람을 부르거나 라운드를 끝냈다.
 *
 * 한 줄 안에서는 `[DONE]` 이 `[PASS]` 보다, 둘 다 멘션보다 앞선다 — "끝났다"는
 * 말이 가장 강한 신호다. 자기 자신을 부른 멘션은 무시한다.
 */
export function parseHandoff(text: string, participants: RoomParticipant[], selfId: string): RoomHandoff {
  const tail = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-HANDOFF_TAIL_LINES);
  const others = participants.filter((participant) => participant.participantId !== selfId);

  for (const line of tail.reverse()) {
    if (line.toUpperCase().includes(ROOM_DONE_MARKER)) {
      return { kind: 'done' };
    }
    if (line.toUpperCase().includes(ROOM_PASS_MARKER)) {
      return { kind: 'pass' };
    }
    const handoff = readLineHandoff(line, others);
    if (handoff) {
      return handoff;
    }
  }
  return { kind: 'none' };
}

/** 순서상 다음 참가자. 혼자 남은 룸이면 null. */
export function nextParticipantAfter(participants: RoomParticipant[], currentId: string): RoomParticipant | null {
  if (participants.length < 2) {
    return null;
  }
  const ordered = [...participants].sort((a, b) => a.position - b.position);
  const index = ordered.findIndex((participant) => participant.participantId === currentId);
  return ordered[(index + 1) % ordered.length] ?? null;
}

/**
 * 사용자 메시지를 누가 받을지. 이름을 여럿 적었으면 그 참가자들이 동시에 답하고,
 * 하나면 그 참가자, 없으면 원래 대화(호스트)가 받는다 — 사용자가 늘 이야기하던
 * 상대가 먼저 답하는 게 자연스럽다.
 */
export function pickSpeakersForUserMessage(text: string, participants: RoomParticipant[]): RoomParticipant[] {
  const mentioned = uniqueParticipants(findAllMentions(text, participants).map((mention) => mention.participant));
  if (mentioned.length > 0) {
    return mentioned;
  }
  const fallback = participants.find((participant) => participant.isHost)
    ?? [...participants].sort((a, b) => a.position - b.position)[0];
  return fallback ? [fallback] : [];
}

/** 사용자 메시지를 먼저 받을 한 명. 여럿을 불렀으면 처음 부른 참가자다. */
export function pickSpeakerForUserMessage(text: string, participants: RoomParticipant[]): RoomParticipant | null {
  return pickSpeakersForUserMessage(text, participants)[0] ?? null;
}
