import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildTurnPrompt,
  findFirstMention,
  isValidRoomDisplayName,
  nextParticipantAfter,
  parseAssignments,
  parseStopRequests,
  parseHandoff,
  buildScheduleSection,
  parseScheduleCancels,
  parseScheduleTime,
  parseSchedules,
  shortScheduleId,
  pickSpeakerForUserMessage,
  pickSpeakersForUserMessage,
  trimFirstTurnDelta,
} from '@/modules/rooms/services/room-prompt.service.js';
import type { RoomMessage, RoomParticipant } from '@/shared/types.js';

function participant(id: string, displayName: string, position: number, extra: Partial<RoomParticipant> = {}): RoomParticipant {
  return {
    participantId: id,
    roomId: 'room',
    sessionId: `session-${id}`,
    provider: 'claude',
    model: null,
    effort: null,
    claudeAccountId: null,
    displayName,
    roleName: `role-${id}`,
    rolePrompt: '',
    persona: '',
    status: 'active',
    position,
    isHost: position === 0,
    isOrigin: position === 0,
    permissionMode: 'ask',
    ...extra,
  };
}

function message(id: number, speaker: string, text: string): RoomMessage {
  return { id, roomId: 'room', speaker, text, status: 'complete', sessionId: null, attachments: [], finalText: null, handoff: null, turnKind: null, task: null, createdAt: '' };
}

// 같은 Claude 라도 역할이 다르면 별개의 참가자다. 이름이 앞부분까지 겹친다.
const host = participant('a', 'Claude', 0, { roleName: '설계자' });
const reviewer = participant('b', 'Claude2', 1, { roleName: '리뷰어' });
const coder = participant('c', 'Codex', 2, { provider: 'codex', roleName: '구현' });
const everyone = [host, reviewer, coder];

test('a mention picks the exact participant, not one whose name is a prefix', () => {
  assert.equal(findFirstMention('@Claude2 이거 봐줘', everyone)?.participantId, 'b');
  assert.equal(findFirstMention('@claude 먼저', everyone)?.participantId, 'a');
  assert.equal(findFirstMention('@Codex 다음 @Claude', everyone)?.participantId, 'c');
  assert.equal(findFirstMention('메일은 a@b.com', everyone), null);
  assert.equal(findFirstMention('메일은 me@Codex.dev', everyone), null);
});

test('a Korean name is recognized even with a particle attached', () => {
  const builder = participant('k1', '빌더', 0);
  const builder2 = participant('k2', '빌더2', 1);
  const korean = [builder, builder2];
  assert.equal(findFirstMention('@빌더가 고쳐줘', korean)?.participantId, 'k1');
  assert.equal(findFirstMention('@빌더2는 테스트', korean)?.participantId, 'k2');
  assert.equal(findFirstMention('(@빌더) 확인', korean)?.participantId, 'k1');
  assert.deepEqual(parseHandoff('수정 끝.\n@빌더2에게 넘깁니다', korean, 'k1'), { kind: 'mention', participantId: 'k2' });
});

test('handoff reads DONE before PASS before a mention, and ignores self mentions', () => {
  assert.deepEqual(parseHandoff('구현했어요.\n@Codex [DONE]', everyone, 'a'), { kind: 'done' });
  assert.deepEqual(parseHandoff('할 말 없음\n[pass]', everyone, 'a'), { kind: 'pass' });
  assert.deepEqual(parseHandoff('리뷰 부탁해요.\n@Claude2', everyone, 'a'), { kind: 'mention', participantId: 'b' });
  assert.deepEqual(parseHandoff('제가 계속할게요 @Claude', everyone, 'a'), { kind: 'none' });
  // 마지막 몇 줄만 본다. 본문 앞쪽의 멘션은 넘김이 아니다.
  assert.deepEqual(parseHandoff('@Codex 가 말한 대로\n1\n2\n3\n끝', everyone, 'a'), { kind: 'none' });
});

test('handoff follows the last line, not a name mentioned on the lines above it', () => {
  // 실제 룸에서 @헤일리를 불렀는데 위 줄의 @패트릭이 잡혀 패트릭이 다시 불렸다.
  assert.deepEqual(
    parseHandoff('@Claude2, 확인했습니다.\n마지막으로 @Codex를 부릅니다.\n@Codex', everyone, 'a'),
    { kind: 'mention', participantId: 'c' },
  );
  // 앞 줄에서 남의 [PASS] 를 인용했다고 라운드가 끝나면 안 된다.
  assert.deepEqual(
    parseHandoff('@Claude2의 [PASS]만 올라왔습니다.\n@Codex, 한 줄로 답해 주세요.\n@Codex', everyone, 'a'),
    { kind: 'mention', participantId: 'c' },
  );
  // 한 줄에 여럿이면 마지막 멘션이 넘김이다.
  assert.deepEqual(parseHandoff('@Claude2 확인 고마워요. 다음은 @Codex', everyone, 'a'), { kind: 'mention', participantId: 'c' });
  // 넘김 뒤에 덧붙인 줄은 건너뛰고 위 줄의 표시를 따른다.
  assert.deepEqual(parseHandoff('구현했어요.\n@Claude2\n(참고: 테스트는 통과)', everyone, 'a'), { kind: 'mention', participantId: 'b' });
  assert.deepEqual(parseHandoff('다음은 me@Codex.dev 로 메일', everyone, 'a'), { kind: 'none' });
});

test('a last line of names alone calls them all at once; names inside a sentence do not', () => {
  assert.deepEqual(parseHandoff('둘에게 묻습니다\n@Claude2 @Codex', everyone, 'a'), { kind: 'group', participantIds: ['b', 'c'] });
  assert.deepEqual(parseHandoff('둘에게 묻습니다\n@Claude2, @Codex', everyone, 'a'), { kind: 'group', participantIds: ['b', 'c'] });
  // 같은 이름을 두 번 적거나 자기를 섞어도 남는 상대가 하나면 평범한 넘김이다.
  assert.deepEqual(parseHandoff('@Claude2 @Claude2', everyone, 'a'), { kind: 'mention', participantId: 'b' });
  assert.deepEqual(parseHandoff('@Claude @Claude2', everyone, 'a'), { kind: 'mention', participantId: 'b' });
  // 문장 속 이름은 동시 호출이 아니다. 마지막 이름에게만 넘긴다.
  assert.deepEqual(parseHandoff('@Claude2 확인 고마워요. 다음은 @Codex', everyone, 'a'), { kind: 'mention', participantId: 'c' });
});

test('a user message naming several participants goes to all of them', () => {
  assert.deepEqual(pickSpeakersForUserMessage('@Claude2 @Codex 자기소개 해줘', everyone).map((p) => p.participantId), ['b', 'c']);
  assert.deepEqual(pickSpeakersForUserMessage('@Codex 테스트 짜줘', everyone).map((p) => p.participantId), ['c']);
  assert.deepEqual(pickSpeakersForUserMessage('다들 어떻게 생각해?', everyone).map((p) => p.participantId), ['a']);
});

test('round robin goes in position order and wraps', () => {
  assert.equal(nextParticipantAfter(everyone, 'a')?.participantId, 'b');
  assert.equal(nextParticipantAfter(everyone, 'c')?.participantId, 'a');
  assert.equal(nextParticipantAfter([host], 'a'), null);
});

test('a user message goes to the mentioned participant, otherwise the host', () => {
  assert.equal(pickSpeakerForUserMessage('@Codex 테스트 짜줘', everyone)?.participantId, 'c');
  assert.equal(pickSpeakerForUserMessage('다들 어떻게 생각해?', everyone)?.participantId, 'a');
});

test('the first turn carries the role brief; later turns only a reminder and the delta', () => {
  const first = buildTurnPrompt({
    me: reviewer,
    participants: everyone,
    delta: [message(1, 'user', '로그인 기능 만들어줘'), message(2, 'a', '설계안입니다')],
    isFirstTurn: true,
    priorContext: '[사용자] 예전 이야기',
  });
  assert.match(first, /"@Claude2" 입니다\. 역할: 리뷰어/);
  assert.match(first, /@Claude: 설계자/);
  assert.match(first, /@Codex: 구현 \(codex\)/);
  assert.match(first, /\[사용자\]\n로그인 기능 만들어줘/);
  assert.match(first, /\[Claude\(설계자\)\]\n설계안입니다/);
  assert.match(first, /예전 이야기/);

  const later = buildTurnPrompt({ me: reviewer, participants: everyone, delta: [], isFirstTurn: false });
  assert.doesNotMatch(later, /지금 룸에 있는 참가자/);
  assert.match(later, /새 메시지 없음/);
});

test('a changed role is briefed again on the next turn, flagged as a change', () => {
  const changed = participant('b', '체커', 1, {
    roleName: '리뷰어',
    rolePrompt: '버그만 번호로 짚는다',
    persona: '깐깐하고 의심이 많다',
  });
  const after = buildTurnPrompt({
    me: changed,
    participants: [host, changed, coder],
    delta: [],
    isFirstTurn: false,
    roleChanged: true,
  });
  // 첫 차례가 아닌데도 역할 안내가 통째로 다시 나가고, 바뀌었다는 표시가 붙는다.
  assert.match(after, /\[바뀜\]/);
  assert.match(after, /"@체커" 입니다\. 역할: 리뷰어/);
  assert.match(after, /역할 설명: 버그만 번호로 짚는다/);
  assert.match(after, /성향: 깐깐하고 의심이 많다/);
  assert.match(after, /지금 룸에 있는 참가자/);

  // 첫 차례에는 바뀜 표시 없이 같은 안내가 나간다.
  const first = buildTurnPrompt({ me: changed, participants: [host, changed, coder], delta: [], isFirstTurn: true });
  assert.doesNotMatch(first, /\[바뀜\]/);
  assert.match(first, /성향: 깐깐하고 의심이 많다/);

  // 바뀐 게 없으면 예전처럼 짧은 알림만 나간다.
  const quiet = buildTurnPrompt({ me: changed, participants: [host, changed, coder], delta: [], isFirstTurn: false });
  assert.doesNotMatch(quiet, /지금 룸에 있는 참가자/);
  assert.doesNotMatch(quiet, /성향:/);
});

test('display names reject spaces, @ and brackets', () => {
  assert.equal(isValidRoomDisplayName('리뷰어'), true);
  assert.equal(isValidRoomDisplayName('Claude-2'), true);
  assert.equal(isValidRoomDisplayName('two words'), false);
  assert.equal(isValidRoomDisplayName('@me'), false);
  assert.equal(isValidRoomDisplayName('[x]'), false);
  assert.equal(isValidRoomDisplayName(''), false);
});

test('assignment lines hand out work, merge per participant, and allow only one editor', () => {
  const assignments = parseAssignments([
    '이렇게 나눕니다.',
    '- [작업 @Claude2 수정] 테스트 작성',
    '1. [작업 @Codex 수정] 구현',
    '[TASK @claude] 문서 정리',
    '[작업 @Claude2] 커버리지 확인',
    '[작업 @없는사람] 무시된다',
    '본문 속 [작업 @Codex] 표시는 줄 머리가 아니라서 무시된다',
  ].join('\n'), everyone);

  assert.deepEqual(assignments, [
    { participantId: 'b', task: { text: '테스트 작성\n커버리지 확인', canEdit: true } },
    // 수정은 먼저 맡은 한 명뿐이다. 같은 폴더를 둘이 동시에 고치면 덮어쓴다.
    { participantId: 'c', task: { text: '구현', canEdit: false } },
    { participantId: 'a', task: { text: '문서 정리', canEdit: false } },
  ]);
  assert.deepEqual(parseAssignments('나눌 일이 없어요 @Claude2', everyone), []);
});

test('줄 맨 앞의 "@이름 할 일" 은 그 참가자를 부르고, 빈 줄 전까지만 그 참가자에게 간다', () => {
  const reply = [
    '상태를 정리했습니다.',
    '',
    '[작업 @Claude2] 대기. VPN 이 끊겨 주입할 수 없습니다.',
    '',
    '@Codex /tmp 의 시험 결과를 main 기준과 견줘 주세요.',
    '깨진 것은 의도/결함으로 나눠 보고해 주세요.',
    '',
    '이 줄은 모두에게 하는 말이라 아무에게도 가지 않습니다.',
  ].join('\n');
  assert.deepEqual(parseAssignments(reply, everyone), [
    { participantId: 'b', task: { text: '대기. VPN 이 끊겨 주입할 수 없습니다.', canEdit: false } },
    { participantId: 'c', task: { text: '/tmp 의 시험 결과를 main 기준과 견줘 주세요.\n깨진 것은 의도/결함으로 나눠 보고해 주세요.', canEdit: false } },
  ]);
  // 다음 부르기가 나오면 앞 부르기의 내용은 거기서 끝난다.
  assert.deepEqual(parseAssignments('@Codex 구현해 주세요\n@Claude2 테스트를 봐 주세요', everyone).map((entry) => [entry.participantId, entry.task.text]), [
    ['c', '구현해 주세요'],
    ['b', '테스트를 봐 주세요'],
  ]);
  // 이름만 적은 줄은 넘김이지 일이 아니다. 줄 중간의 @이름, 이름 뒤에 붙여 쓴 말도 부르기가 아니다.
  assert.deepEqual(parseAssignments('결과를 봤습니다.\n@Codex', everyone), []);
  assert.deepEqual(parseAssignments('@claude @Claude2', everyone), []);
  assert.deepEqual(parseAssignments('어제 @Codex 가 한 말대로\n@Codex의 결과를 보면', everyone), []);
  // 부르기는 마지막 답에서만 읽는다. 일하는 중에 남긴 말은 아니다.
  assert.deepEqual(parseAssignments('@Codex 중간에 남긴 말\n최종 답', everyone, '최종 답'), []);
});

test('"@A, @B 할 일 … [END]" 는 둘이 같은 내용을 받고, 다음 부르기는 자기 블록만 받는다', () => {
  const reply = [
    '@Codex, @Claude2 이 둘을 함께 봐 주세요.',
    '1) 빌드가 되는지',
    '',
    '2) 테스트가 도는지',
    '[END]',
    '@claude 이어서 문서를 고쳐 주세요.',
    '',
    '이 줄은 아무에게도 가지 않습니다.',
  ].join('\n');
  const both = '이 둘을 함께 봐 주세요.\n1) 빌드가 되는지\n\n2) 테스트가 도는지';
  assert.deepEqual(parseAssignments(reply, everyone).map((entry) => [entry.participantId, entry.task.text]), [
    ['c', both],
    ['b', both],
    ['a', '이어서 문서를 고쳐 주세요.'],
  ]);
  // "와/과" 로 이어도, 한 줄 끝에 [END] 를 붙여도 된다.
  assert.deepEqual(parseAssignments('@Codex와 @Claude2 같이 봐 주세요 [END]\n다른 말', everyone).map((entry) => [entry.participantId, entry.task.text]), [
    ['c', '같이 봐 주세요'],
    ['b', '같이 봐 주세요'],
  ]);
  // 다른 대화 주소는 참가자가 아니므로 룸 일이 되지 않는다.
  assert.deepEqual(parseAssignments('@Codex @4c3bd832 둘 다 봐 주세요', everyone).map((entry) => entry.participantId), ['c']);
});

test('each turn mode adds its own instructions', () => {
  const base = { me: host, participants: everyone, delta: [message(1, 'user', '해줘')], isFirstTurn: false };
  assert.match(buildTurnPrompt({ ...base, mode: { kind: 'plan' } }), /\[작업 @이름 수정\]/);
  assert.match(
    buildTurnPrompt({ ...base, mode: { kind: 'task', task: { text: '조사', canEdit: false }, leadName: 'Claude2' } }),
    /@Claude2 가 맡긴 일입니다: 조사[\s\S]*파일 수정: 불가/,
  );
  assert.match(buildTurnPrompt({ ...base, mode: { kind: 'comment', onName: 'Codex' } }), /방금 @Codex 의 답/);
  assert.match(buildTurnPrompt({ ...base, mode: { kind: 'summary' } }), /\[정리\]/);
  assert.doesNotMatch(buildTurnPrompt(base), /\[분담\]|\[맡은 일\]|\[의견\]|\[정리\]/);
});

test('예약 시각은 상대·시각·날짜로 읽고, 지난 시각만 적으면 내일로 본다', () => {
  const now = new Date(2026, 10, 2, 14, 33);
  assert.equal(parseScheduleTime('+20분', now)?.getTime(), new Date(2026, 10, 2, 14, 53).getTime());
  assert.equal(parseScheduleTime('2시간 후', now)?.getTime(), new Date(2026, 10, 2, 16, 33).getTime());
  assert.equal(parseScheduleTime('14:50', now)?.getTime(), new Date(2026, 10, 2, 14, 50).getTime());
  assert.equal(parseScheduleTime('09:00', now)?.getTime(), new Date(2026, 10, 3, 9, 0).getTime());
  assert.equal(parseScheduleTime('2026-11-03 10:05', now)?.getTime(), new Date(2026, 10, 3, 10, 5).getTime());
  assert.equal(parseScheduleTime('곧', now), null);
  assert.equal(parseScheduleTime('25:00', now), null);
});

test('답의 예약 줄을 읽고, 이름이 없으면 적은 참가자에게 돌아오게 한다', () => {
  const now = new Date(2026, 10, 2, 14, 33);
  const schedules = parseSchedules([
    '장애가 끝나면 보겠습니다.',
    '[예약 14:51] 장애 66 끝났는지 보고 분석 시작',
    '- [schedule +30m] @리오 16번 주입',
    '[예약 2020-01-01 10:00] 지난 시각은 버린다',
    '[예약 언젠가] 못 읽는 시각도 버린다',
    '[DONE]',
  ].join('\n'), { displayName: '케이' }, now);

  assert.deepEqual(schedules.map((schedule) => schedule.content), ['@케이 장애 66 끝났는지 보고 분석 시작', '@리오 16번 주입']);
  assert.equal(schedules[0].at.getTime(), new Date(2026, 10, 2, 14, 51).getTime());
  assert.equal(schedules[1].at.getTime(), new Date(2026, 10, 2, 15, 3).getTime());
});

test('받을 사람을 "이름:" 으로 앞에 적은 예약도 그 참가자에게 간다', () => {
  const now = new Date(2026, 10, 4, 13, 30);
  const schedules = parseSchedules([
    '[예약 13:41] 에스터: 질의 결과 확인',
    '[예약 13:42] @리오: 주입 확인',
    '[예약 13:43] @없는이 확인',
  ].join('\n'), { displayName: '에스터' }, now, [{ displayName: '리오' }]);
  assert.deepEqual(schedules.map((schedule) => schedule.content), [
    '@에스터 질의 결과 확인',
    '@리오 주입 확인',
    // 모르는 이름을 부르면 받을 사람을 찾지 못하므로 적은 참가자에게 돌아온다.
    '@에스터 @없는이 확인',
  ]);
});

test('역할 안내와 짧은 알림 모두 sleep 대신 예약하라고 알린다', () => {
  const me = participant('a', '케이', 0);
  const prompt = buildTurnPrompt({ me, participants: [me], delta: [], isFirstTurn: true, mode: { kind: 'turn' }, turn: { count: 1, max: 6 } } as never);
  assert.match(prompt, /\[예약 14:50\] 할 일/);
});

test('꾸며 쓴 예약 줄도 읽고, 방금 지난 시각은 내일이 아니라 지금으로 본다', () => {
  const now = new Date(2026, 10, 2, 14, 46);
  const schedules = parseSchedules([
    '**[예약 14:45]** 테스트 한번 찍기',
    '> `[예약 +1분]` @리오 확인',
    '1. [예약 15:10] 정리',
  ].join('\n'), { displayName: '케이' }, now);

  assert.deepEqual(schedules.map((schedule) => schedule.content), ['@케이 테스트 한번 찍기', '@리오 확인', '@케이 정리']);
  assert.equal(schedules[0].at.getTime(), now.getTime());
  // 한참 지난 시각은 여전히 내일이다.
  assert.equal(parseScheduleTime('14:00', now)?.getTime(), new Date(2026, 10, 3, 14, 0).getTime());
});

test('예약 취소 줄에서 번호들을 읽는다', () => {
  assert.deepEqual(parseScheduleCancels('정리합니다.\n[예약취소 #A1B2C3]\n- `[예약 취소 #d4e5f6, #0a0b0c]`\n[DONE]'), ['a1b2c3', 'd4e5f6', '0a0b0c']);
  assert.deepEqual(parseScheduleCancels('[예약 14:50] 이건 취소가 아니다'), []);
});

test('걸린 예약은 짧은 번호와 함께 프롬프트에 실린다', () => {
  const now = new Date(2026, 10, 2, 18, 0);
  const id = '3f2a9c1e-0000-4000-8000-000000000000';
  const section = buildScheduleSection([{ id, at: new Date(2026, 10, 2, 18, 29), content: '@리오 F-68 대조' }], now);
  assert.equal(shortScheduleId(id), '3f2a9c');
  assert.match(section ?? '', /\[걸린 예약 1개\] 다시 적지 마세요/);
  assert.match(section ?? '', /- #3f2a9c 18:29 @리오 F-68 대조/);
  assert.equal(buildScheduleSection([], now), null);
});

test('새 세션의 첫 차례에는 마지막 사용자 글부터만 넘긴다', () => {
  const delta = [
    message(1, 'user', '예전 요청'),
    message(2, 'a', '예전 답'),
    message(3, 'user', '지금 요청'),
    message(4, 'a', '지금 답'),
  ];
  assert.deepEqual(trimFirstTurnDelta(delta).map((row) => row.id), [3, 4]);
  // 사용자 글이 없으면 자기를 부른 마지막 글 하나만 준다.
  assert.deepEqual(trimFirstTurnDelta([message(1, 'a', '앞'), message(2, 'b', '@Claude2 봐줘')]).map((row) => row.id), [2]);
  assert.deepEqual(trimFirstTurnDelta([]), []);
});

test('부르기 규칙은 첫 안내와 매 차례 알림 모두에 들어간다', () => {
  const me = { participantId: 'a', displayName: '케이', roleName: '정리자', rolePrompt: '', persona: '', provider: 'claude' } as never;
  const first = buildTurnPrompt({ me, participants: [me], delta: [], isFirstTurn: true, roomAddress: '070fae16' });
  const later = buildTurnPrompt({ me, participants: [me], delta: [], isFirstTurn: false, roomAddress: '070fae16' });
  for (const prompt of [first, later]) {
    // 부르기는 줄 맨 앞의 "@" 하나로 같다: 룸 참가자는 "@이름", 룸 밖 대화는 "@#번호".
    assert.match(prompt, /"@이름 할 일"/);
    assert.match(prompt, /"@#번호 할 일"/);
    assert.match(prompt, /빈 줄/);
    assert.match(prompt, /이 룸의 주소: #070fae16/);
  }
});

test('방장의 "[중지 @이름]" 줄에서 멈출 참가자를 읽고, 코드 블록 안은 읽지 않는다', () => {
  assert.deepEqual(parseStopRequests('알겠습니다.\n[중지 @리오]\n- [stop @베라 @케이]\n본문 속 [중지 @로이] 는 아니다'), ['리오', '베라', '케이']);
  assert.deepEqual(parseStopRequests('```\n[중지 @리오]\n```'), []);
});
