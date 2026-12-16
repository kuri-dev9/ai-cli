import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, roomsDb, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import {
  closeScheduledMessageDispatcher,
  dispatchDueScheduledMessages,
  initializeScheduledMessageDispatcher,
  wakeScheduledMessageDispatcher,
} from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduleFromSettledRun } from '@/modules/scheduled-messages/services/reply-schedules.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import {
  buildSignalContent,
  checkSignalLoop,
  listSignalTargets,
  MAX_SIGNAL_HOPS,
  MAX_SIGNALS_PER_WINDOW,
  peekSignalHop,
  peekSignalSender,
  recordDeliveredSignal,
  resetSignalHopsForTest,
  resolveSignalTarget,
  sendSignalsFromReply,
  setSignalWaker,
  simulateSignalStateRestartForTest,
  shortSessionId,
} from '@/modules/scheduled-messages/services/session-signals.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import { parseScheduleLines, parseSignalLines } from '@/shared/schedule-time.js';
import { createNormalizedMessage } from '@/shared/utils.js';

const SOURCE = '11111111-1111-4111-8111-aaaaaaaaaaaa';
const TARGET = '22222222-2222-4222-8222-bbbbbbbbbbbb';
const OTHER_PROJECT_TARGET = '33333333-3333-4333-8333-cccccccccccc';
const ROOM_HOST = '44444444-4444-4444-8444-dddddddddddd';
const ROOM_MEMBER = '55555555-5555-4555-8555-eeeeeeeeeeee';

async function withSignalWorld(runTest: (userId: number) => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'session-signals-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  resetSignalHopsForTest();

  try {
    const user = userDb.createUser('signaller', 'hash');
    sessionsDb.createAppSession(SOURCE, 'claude', '/work/alpha', '보내는 대화');
    sessionsDb.createAppSession(TARGET, 'codex', '/work/alpha', '빌드봇');
    sessionsDb.createAppSession(OTHER_PROJECT_TARGET, 'claude', '/work/beta', '빌드봇');
    sessionsDb.createAppSession(ROOM_HOST, 'claude', '/work/alpha', '팀 룸');
    sessionsDb.createAppSession(ROOM_MEMBER, 'claude', '/work/alpha', '룸 참가자');
    roomsDb.createRoom(
      { roomId: 'room-1', hostSessionId: ROOM_HOST, projectPath: '/work/alpha', permissionMode: 'ask', maxAutoTurns: 6 },
      [
        { participant_id: 'p-host', session_id: ROOM_HOST, provider: 'claude', model: null, claude_account_id: null, display_name: '방장', role_name: '방장', role_prompt: '', persona: '', status: 'active', position: 0 },
        { participant_id: 'p-member', session_id: ROOM_MEMBER, provider: 'claude', model: null, claude_account_id: null, display_name: '참가자', role_name: '검토', role_prompt: '', persona: '', status: 'active', position: 1 },
      ],
    );
    await runTest(Number(user.id));
  } finally {
    chatRunRegistry.clearAll();
    resetSignalHopsForTest();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

function finishRunWithReply(sessionId: string, userId: number, reply: string): void {
  const run = chatRunRegistry.startRun({ appSessionId: sessionId, provider: 'claude', providerSessionId: null, connection: null, userId });
  assert.ok(run);
  run.writer.send(createNormalizedMessage({ kind: 'text', role: 'assistant', content: reply, sessionId, provider: 'claude' }));
  chatRunRegistry.completeRun(sessionId, { exitCode: 0 });
}

type RunCall = { command: string; sessionId: unknown };

function createRuntime(runs: RunCall[], aborts: string[] = []) {
  return {
    hasRuntime: () => true,
    run: async (_provider: string, command: string, options: Record<string, unknown>) => {
      runs.push({ command, sessionId: options.sessionId });
    },
    abort: async (_provider: string, sessionId: string) => {
      aborts.push(sessionId);
      return true;
    },
  } as never;
}

test('신호 줄은 대상이 붙은 것만 읽고, 일반 예약 줄과 겹치지 않는다', () => {
  const now = new Date(2026, 11, 9, 10, 0);
  const text = [
    '[신호 @빌드봇] 배포 끝났어',
    '- **[예약 +10분 @alpha/빌드봇] 다시 확인**',
    '[신호 @#bbbbbbbb] 번호로 보냄',
    '[예약 +5분] 내 할 일',
    '[예약취소 #a1b2c3]',
    '[신호] 대상 없음',
  ].join('\n');

  const signals = parseSignalLines(text, now);
  assert.deepEqual(signals.map((signal) => [signal.target, signal.task, signal.at.getTime() - now.getTime()]), [
    ['빌드봇', '배포 끝났어', 0],
    ['alpha/빌드봇', '다시 확인', 10 * 60_000],
    ['#bbbbbbbb', '번호로 보냄', 0],
  ]);
  // 대상이 붙은 예약은 일반 예약으로 걸리지 않는다.
  assert.deepEqual(parseScheduleLines(text, now).map((schedule) => schedule.task), ['내 할 일']);
});

test('대상은 제목·프로젝트/제목·짧은 번호로 찾고, 룸 참가자는 대상이 아니다', async () => {
  await withSignalWorld(() => {
    // 같은 제목이 둘이면 보내는 대화와 같은 프로젝트의 것을 고른다.
    const sameProject = resolveSignalTarget('빌드봇', SOURCE);
    assert.ok(sameProject.ok);
    assert.equal(sameProject.target.sessionId, TARGET);

    const byProject = resolveSignalTarget('beta/빌드봇', SOURCE);
    assert.ok(byProject.ok);
    assert.equal(byProject.target.sessionId, OTHER_PROJECT_TARGET);

    const byId = resolveSignalTarget(`#${shortSessionId(OTHER_PROJECT_TARGET)}`, SOURCE);
    assert.ok(byId.ok);
    assert.equal(byId.target.sessionId, OTHER_PROJECT_TARGET);

    // 프로젝트가 다른 대화에서 보내면 어느 빌드봇인지 모른다.
    const ambiguous = resolveSignalTarget('빌드봇', null);
    assert.equal(ambiguous.ok, false);

    // 룸은 방장(룸이 된 대화)으로만 받는다.
    const room = resolveSignalTarget('팀 룸', SOURCE);
    assert.ok(room.ok);
    assert.equal(room.target.isRoom, true);
    assert.equal(resolveSignalTarget('룸 참가자', SOURCE).ok, false);
    assert.equal(resolveSignalTarget(ROOM_MEMBER, SOURCE).ok, false);
    assert.ok(!listSignalTargets().some((target) => target.sessionId === ROOM_MEMBER));
  });
});

test('답에 남긴 신호는 대상 대화 앞으로 걸리고, 못 찾으면 보낸 대화에 실패로 남는다', async () => {
  await withSignalWorld((userId) => {
    let woke = 0;
    setSignalWaker(() => { woke += 1; });
    finishRunWithReply(SOURCE, userId, '빌드봇에 알렸습니다.\n[신호 @빌드봇] 배포 끝났어\n[신호 @없는대화] 안녕');
    scheduleFromSettledRun(SOURCE);
    setSignalWaker(null);

    const delivered = scheduledMessagesDb.listPendingForSession(TARGET);
    assert.equal(delivered.length, 1);
    assert.match(delivered[0].content, /^\[신호\] 다른 대화 "보내는 대화"\(프로젝트 alpha, #aaaaaaaa\)에서 보냈습니다\./);
    assert.match(delivered[0].content, /배포 끝났어$/);
    assert.deepEqual(JSON.parse(delivered[0].options).signal, { fromSessionId: SOURCE, hop: 1 });
    assert.equal(woke, 1, '지금 보낼 신호가 있으면 실행기를 깨운다');

    const failed = scheduledMessagesDb.listForSession(userId, SOURCE).filter((row) => row.status === 'failed');
    assert.equal(failed.length, 1);
    assert.match(failed[0].failure_reason ?? '', /찾지 못했습니다/);
  });
});

test('신호가 신호를 부르며 이어지면 정해진 횟수에서 멈춘다', async () => {
  await withSignalWorld((userId) => {
    // 이 대화의 다음 실행은 이미 한도만큼 이어진 신호로 시작된 것이다.
    recordDeliveredSignal(TARGET, MAX_SIGNAL_HOPS, Date.now() - 1);
    finishRunWithReply(TARGET, userId, '[신호 @보내는 대화] 다시 너 차례');
    scheduleFromSettledRun(TARGET);
    assert.equal(scheduledMessagesDb.listPendingForSession(SOURCE).length, 0);
    const failed = scheduledMessagesDb.listForSession(userId, TARGET).filter((row) => row.status === 'failed');
    assert.match(failed[0]?.failure_reason ?? '', /연달아 이어져/);

    // 그 뒤 사용자가 직접 시작한 실행은 처음부터 다시 센다.
    finishRunWithReply(TARGET, userId, '[신호 @보내는 대화] 새 일');
    scheduleFromSettledRun(TARGET);
    const pending = scheduledMessagesDb.listPendingForSession(SOURCE);
    assert.equal(pending.length, 1);
    assert.equal(JSON.parse(pending[0].options).signal.hop, 1);
  });
});

test('받는 대화가 일하는 중이면 신호는 끊지 않고 뒤로 미룬다', async () => {
  await withSignalWorld(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: TARGET,
      content: '배포 끝',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
      fromSessionId: SOURCE,
    });
    chatRunRegistry.startRun({ appSessionId: TARGET, provider: 'codex', providerSessionId: null, connection: null, userId });

    const runs: RunCall[] = [];
    const aborts: string[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs, aborts));
    assert.deepEqual(aborts, []);
    assert.equal(runs.length, 0);
    const [row] = scheduledMessagesDb.listPendingForSession(TARGET);
    assert.ok(row, '다시 기다리는 상태여야 한다');
    assert.ok(new Date(row.scheduled_for).getTime() > Date.now());

    // 일이 끝나면 들어간다.
    chatRunRegistry.completeRun(TARGET, { exitCode: 0 });
    scheduledMessagesDb.reschedule(row.id, new Date(Date.now() - 1_000));
    await dispatchDueScheduledMessages(createRuntime(runs, aborts));
    assert.equal(runs.length, 1);
    assert.match(runs[0].command, /^\[신호\] 사용자가 다른 대화 "보내는 대화"/);
    assert.match(runs[0].command, /배포 끝$/);
  });
});

test('화면에서 룸 참가자에게 직접 신호를 보낼 수 없다', async () => {
  await withSignalWorld((userId) => {
    assert.throws(() => scheduledMessagesService.schedule({
      userId,
      sessionId: ROOM_MEMBER,
      content: '안녕',
      scheduledFor: new Date().toISOString(),
      fromSessionId: SOURCE,
    }), /cannot receive signals/);
  });
});

test('같은 곳으로 가는 신호 줄은 한 통으로 합치고, 대상만 적은 머리 줄은 아래 줄들을 내용으로 받는다', () => {
  const now = new Date(2026, 11, 9, 10, 0);
  const merged = parseSignalLines([
    '확인했습니다.',
    '[신호 @#070fae16] 열림: RCA 8008 열림 / 생성기 8009 열림',
    '[신호 @#070fae16] 본 화면 이름: Graphio Probe RCA',
    '[신호 @#070fae16] 오류 문구: 생성기 favicon.ico 404',
  ].join('\n'), now);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].task, '열림: RCA 8008 열림 / 생성기 8009 열림\n본 화면 이름: Graphio Probe RCA\n오류 문구: 생성기 favicon.ico 404');

  const block = parseSignalLines([
    '[신호 @베라]',
    '서버 화면을 확인해 주세요.',
    '- 8008 RCA 화면',
    '- 8009 생성기 화면',
    '',
    '베라에게 보냈습니다.',
  ].join('\n'), now);
  assert.deepEqual(block.map((signal) => [signal.target, signal.task]), [['베라', '서버 화면을 확인해 주세요.\n- 8008 RCA 화면\n- 8009 생성기 화면']]);

  // 같은 줄에 내용이 있어도 바로 아래 줄은 이어지는 내용이다. 빈 줄 뒤는 답의 다른 말이다.
  const inline = parseSignalLines('[신호 @베라] 확인 부탁\n- 8008 화면\n\n베라에게 보냈습니다.', now);
  assert.equal(inline[0].task, '확인 부탁\n- 8008 화면');

  // "다음과 같습니다." 로 끝나면 빈 줄 너머의 목록까지 보낸다. 실제로 여기서 잘렸다.
  const lead = parseSignalLines([
    '[신호 @#4c3bd832] 이어서 점검해 주세요. 바뀐 것은 다음과 같습니다.',
    '',
    '- RCA 화면 문구',
    '- 생성기 포트 8009',
    '',
    '보냈습니다.',
  ].join('\n'), now);
  assert.equal(lead[0].task, '이어서 점검해 주세요. 바뀐 것은 다음과 같습니다.\n\n- RCA 화면 문구\n- 생성기 포트 8009');

  // [END] 가 있으면 빈 줄이 여럿 있어도 거기까지다.
  const ended = parseSignalLines('[신호 @베라] 첫 문단\n\n둘째 문단\n[END]\n보냈습니다.', now);
  assert.equal(ended[0].task, '첫 문단\n\n둘째 문단');
});

test('대상을 못 찾으면 후보를 붙여 보낸 대화로 돌려보낸다', async () => {
  await withSignalWorld((userId) => {
    finishRunWithReply(SOURCE, userId, '[신호 @alpha-빌드봇-87] 배포 끝났어');
    scheduleFromSettledRun(SOURCE);

    const [notice] = scheduledMessagesDb.listPendingForSession(SOURCE);
    assert.ok(notice, '보낸 대화로 실패 안내가 와야 한다');
    assert.match(notice.content, /^\[신호 실패\] "@alpha-빌드봇-87"/);
    assert.match(notice.content, new RegExp(`빌드봇\\(alpha\\) #${shortSessionId(TARGET)}`));
    assert.match(notice.content, /보내려던 내용:\n배포 끝났어$/);
    assert.equal(scheduledMessagesDb.listPendingForSession(TARGET).length, 0);
  });
});

test('룸 참가자를 가리키면 그 룸으로 보내라고 알려 준다', async () => {
  await withSignalWorld(() => {
    const resolved = resolveSignalTarget('룸 참가자', SOURCE);
    assert.equal(resolved.ok, false);
    assert.match(resolved.ok ? '' : resolved.reason, new RegExp(`룸 참가자라 직접 받지 못합니다\\. 그 룸\\(#${shortSessionId(ROOM_HOST)}\\)`));
  });
});

test('룸이 자기 참가자에게 보낸 신호는 실패가 아니라 룸 안의 "@이름" 부름이 된다', async () => {
  await withSignalWorld((userId) => {
    const now = new Date('2026-12-09T13:00:00Z');
    const byName = sendSignalsFromReply({ sessionId: ROOM_HOST, userId, text: '[신호 @참가자] 서버 판정 확인해 줘', previousHop: 0, now });
    const byTitle = sendSignalsFromReply({ sessionId: ROOM_HOST, userId, text: '[신호 @룸 참가자] 결과 정리해 줘', previousHop: 0, now });
    assert.deepEqual([...byName, ...byTitle].map((row) => [row.session_id, row.content]), [
      [ROOM_HOST, '@참가자 서버 판정 확인해 줘'],
      [ROOM_HOST, '@참가자 결과 정리해 줘'],
    ]);
    assert.equal(scheduledMessagesDb.listForSession(userId, ROOM_HOST).some((row) => row.status === 'failed'), false);

    // 룸이 아닌 대화가 참가자를 가리키면 여전히 보낼 수 없다.
    const fromOutside = sendSignalsFromReply({ sessionId: SOURCE, userId, text: '[신호 @참가자] 안녕', previousHop: 0, now });
    assert.equal(fromOutside.every((row) => row.session_id === SOURCE), true);
  });
});

test('자기 자신을 가리킨 신호·예약 줄은 실패가 아니라 자기 예약이 된다', async () => {
  await withSignalWorld((userId) => {
    const now = new Date('2026-12-09T13:00:00Z');
    const fromRoom = sendSignalsFromReply({ sessionId: ROOM_HOST, userId, text: '[예약 23:25 @방장] 결과 파일 확인', previousHop: 0, now });
    const byAddress = sendSignalsFromReply({ sessionId: SOURCE, userId, text: `[신호 @#${shortSessionId(SOURCE)}] 다시 보기`, previousHop: 0, now });
    assert.deepEqual([...fromRoom, ...byAddress].map((row) => [row.session_id, row.content]), [
      [ROOM_HOST, '결과 파일 확인'],
      [SOURCE, '다시 보기'],
    ]);
    for (const sessionId of [ROOM_HOST, SOURCE]) {
      assert.equal(scheduledMessagesDb.listForSession(userId, sessionId).some((row) => row.status === 'failed'), false);
    }
  });
});

test('한 대화의 긴 실행이 다른 대화의 예약을 붙잡지 않는다', async () => {
  await withSignalWorld(async (userId) => {
    const runs: RunCall[] = [];
    let releaseLongRun: () => void = () => {};
    const runtime = {
      hasRuntime: () => true,
      run: async (_provider: string, command: string, options: Record<string, unknown>) => {
        runs.push({ command, sessionId: options.sessionId });
        if (options.sessionId === TARGET) {
          await new Promise<void>((resolve) => { releaseLongRun = resolve; });
        }
      },
      abort: async () => true,
    } as never;

    scheduledMessagesDb.create({ userId, sessionId: TARGET, content: '긴 일', options: {}, scheduledFor: new Date(Date.now() - 1_000) });
    initializeScheduledMessageDispatcher(runtime);
    try {
      const waitFor = async (check: () => boolean) => {
        for (let i = 0; i < 100 && !check(); i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return check();
      };
      assert.ok(await waitFor(() => runs.some((run) => run.sessionId === TARGET)), '긴 일이 시작돼야 한다');

      // 긴 일이 도는 동안 다른 대화의 예약이 때가 된다.
      scheduledMessagesDb.create({ userId, sessionId: OTHER_PROJECT_TARGET, content: '짧은 일', options: {}, scheduledFor: new Date(Date.now() - 1_000) });
      wakeScheduledMessageDispatcher();
      assert.ok(await waitFor(() => runs.some((run) => run.sessionId === OTHER_PROJECT_TARGET)), '다른 대화의 예약이 긴 일에 막히면 안 된다');
    } finally {
      closeScheduledMessageDispatcher();
      releaseLongRun();
      chatRunRegistry.completeRun(TARGET, { exitCode: 0 });
    }
  });
});

test('맡긴 일을 마치면 받은 쪽이 회신을 잊어도 마지막 답이 보낸 쪽에 자동으로 돌아간다', async () => {
  await withSignalWorld((userId) => {
    recordDeliveredSignal(TARGET, 1, Date.now() - 1_000, { fromSessionId: SOURCE });
    finishRunWithReply(TARGET, userId, '점검을 마쳤습니다. 결론: 이상 없음');
    scheduleFromSettledRun(TARGET);

    const [reply] = scheduledMessagesDb.listPendingForSession(SOURCE);
    assert.ok(reply, '보낸 대화 앞으로 회신이 걸려야 한다');
    assert.match(reply.content, /^\[회신\] "빌드봇"\(프로젝트 alpha, #\w+\) 가 맡긴 일을 마치고 답했습니다\./);
    assert.match(reply.content, /결론: 이상 없음$/);
    const options = JSON.parse(reply.options);
    assert.equal(options.signal.fromSessionId, TARGET);
    assert.equal(options.signal.isReply, true);
    assert.equal(options.signal.hop, 2);

    // 회신을 받아 한 실행은 다시 자동 회신하지 않는다 — 핑퐁이 생기지 않는다.
    recordDeliveredSignal(SOURCE, 2, Date.now() - 1_000, { fromSessionId: TARGET, isReply: true });
    finishRunWithReply(SOURCE, userId, '확인했습니다');
    scheduleFromSettledRun(SOURCE);
    assert.equal(scheduledMessagesDb.listPendingForSession(TARGET).length, 0);
  });
});

test('받은 쪽이 직접 회신 줄을 쓰면 자동 회신은 겹치지 않고, 그 줄이 회신으로 표시된다', async () => {
  await withSignalWorld((userId) => {
    recordDeliveredSignal(TARGET, 1, Date.now() - 1_000, { fromSessionId: SOURCE });
    finishRunWithReply(TARGET, userId, `다 했습니다.\n[신호 @#${shortSessionId(SOURCE)}] R1 끝`);
    scheduleFromSettledRun(TARGET);

    const rows = scheduledMessagesDb.listPendingForSession(SOURCE);
    assert.equal(rows.length, 1);
    assert.match(rows[0].content, /R1 끝$/);
    assert.equal(JSON.parse(rows[0].options).signal.isReply, true);
  });
});

test('입력창에서 고른 "@프로젝트 · 제목(#번호)" 는 괄호 안의 번호로 대상을 찾는다', async () => {
  await withSignalWorld(() => {
    const resolved = resolveSignalTarget(`@아무 프로젝트 · 아무 이름(#${shortSessionId(OTHER_PROJECT_TARGET)})`, SOURCE);
    assert.equal(resolved.ok && resolved.target.sessionId, OTHER_PROJECT_TARGET);

    // 화면에는 사용자가 바꾼 프로젝트 이름을 보인다. 주소에 쓰는 폴더 이름은 그대로다.
    const before = listSignalTargets().find((target) => target.sessionId === OTHER_PROJECT_TARGET);
    assert.ok(before);
    assert.equal(before.projectLabel, before.projectName);
    projectsDb.updateCustomProjectName(before.projectPath, '회의');
    const renamed = listSignalTargets().find((target) => target.sessionId === OTHER_PROJECT_TARGET);
    assert.deepEqual([renamed?.projectLabel, renamed?.projectName], ['회의', before.projectName]);
  });
});

test('룸 안의 부름은 신호 횟수에 막히지 않고, 회신을 받은 뒤 새로 맡기는 일은 처음부터 센다', async () => {
  await withSignalWorld((userId) => {
    const now = new Date('2026-12-09T13:00:00Z');
    // 이미 횟수를 다 쓴 룸이라도 자기 참가자를 부르는 것은 룸 안의 일이다.
    const inRoom = sendSignalsFromReply({ sessionId: ROOM_HOST, userId, text: '[신호 @참가자] 다음 묶음 넣어 줘', previousHop: MAX_SIGNAL_HOPS, now });
    assert.deepEqual(inRoom.map((row) => [row.session_id, row.content]), [[ROOM_HOST, '@참가자 다음 묶음 넣어 줘']]);
    assert.equal(JSON.parse(inRoom[0].options).signal, undefined);
    assert.equal(scheduledMessagesDb.listForSession(userId, ROOM_HOST).some((row) => row.status === 'failed'), false);

    // 회신을 받은 대화는 사슬이 끊겨, 다시 맡기는 신호가 1단계부터다.
    recordDeliveredSignal(ROOM_HOST, MAX_SIGNAL_HOPS, Date.now(), { fromSessionId: TARGET, isReply: true });
    assert.equal(peekSignalHop(ROOM_HOST, 60_000), 0);
  });
});

test('일을 맡긴 쪽에 보내는 회신은 신호 횟수를 다 써도 막히지 않는다', async () => {
  await withSignalWorld((userId) => {
    const now = new Date('2026-12-09T13:00:00Z');
    const sent = sendSignalsFromReply({
      sessionId: TARGET,
      userId,
      text: `[신호 @#${shortSessionId(ROOM_HOST)}] 수정확인 끝`,
      previousHop: MAX_SIGNAL_HOPS,
      replyTo: ROOM_HOST,
      now,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].session_id, ROOM_HOST);
    assert.equal(JSON.parse(sent[0].options).signal.isReply, true);

    // 맡긴 쪽이 아닌 곳으로 새로 보내는 것은 여전히 막힌다.
    const blocked = sendSignalsFromReply({ sessionId: TARGET, userId, text: '[신호 @#' + shortSessionId(SOURCE) + '] 또 해 줘', previousHop: MAX_SIGNAL_HOPS, replyTo: ROOM_HOST, now });
    assert.equal(blocked.length, 0);
    assert.equal(scheduledMessagesDb.listForSession(userId, TARGET).some((row) => row.status === 'failed'), true);
  });
});

test('룸은 신호 사슬로 막지 않고, 짧은 시간에 너무 많이 보낼 때만 막는다', async () => {
  await withSignalWorld((userId) => {
    const now = new Date('2026-12-09T13:00:00Z');
    // 사슬이 길게 이어진 것처럼 보여도 룸이 다른 대화에 일을 맡기는 것은 간다.
    const sent = sendSignalsFromReply({ sessionId: ROOM_HOST, userId, text: '[신호 @#' + shortSessionId(TARGET) + '] C-4 결정 물어봄', previousHop: MAX_SIGNAL_HOPS + 3, now });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].session_id, TARGET);

    // 일반 대화는 여전히 사슬로 막힌다.
    assert.match(checkSignalLoop(SOURCE, MAX_SIGNAL_HOPS + 1) ?? '', /5번 연달아/);

    // 룸도 빈도는 막힌다.
    for (let i = 1; i < MAX_SIGNALS_PER_WINDOW; i += 1) {
      assert.equal(checkSignalLoop(ROOM_HOST, 1), null);
    }
    assert.match(checkSignalLoop(ROOM_HOST, 1) ?? '', /넘게 보내 잠시 막았습니다/);
  });
});

test('쓰는 법을 설명하며 인용한 신호·예약 문법과 코드 블록은 실제로 보내지 않는다', () => {
  const now = new Date('2026-12-10T01:00:00Z');
  const text = [
    '`[신호 @리오]`(등)는 룸 안의 부름으로 바뀝니다.',
    '- `[신호 @대상] 할 일` 줄을 쓰면 됩니다.',
    '```',
    '[신호 @로이] 코드 블록 안의 예시',
    '```',
    '`[예약 +10분] 테스트 돌리기`',
    '[신호 @로이] 진짜 신호',
  ].join('\n');
  assert.deepEqual(parseSignalLines(text, now).map((signal) => [signal.target, signal.task]), [['로이', '진짜 신호']]);
  // 줄 전체를 코드로 감싼 예약은 여전히 읽는다.
  assert.deepEqual(parseScheduleLines(text, now).map((schedule) => schedule.task), ['테스트 돌리기']);
});

test('대화를 줄인 요약에 적힌 신호 문법은 보내지 않고, 그 뒤의 진짜 답만 읽는다', async () => {
  await withSignalWorld((userId) => {
    const run = chatRunRegistry.startRun({ appSessionId: SOURCE, provider: 'claude', providerSessionId: null, connection: null, userId });
    assert.ok(run);
    run.writer.send(createNormalizedMessage({
      kind: 'text',
      role: 'assistant',
      isCompactSummary: true,
      content: 'This session is being continued from a previous conversation.\n     - `[신호 @대상]` lines, `@#addr` call blocks',
      sessionId: SOURCE,
      provider: 'claude',
    }));
    run.writer.send(createNormalizedMessage({ kind: 'text', role: 'assistant', content: '요약 뒤의 답입니다.', sessionId: SOURCE, provider: 'claude' }));
    chatRunRegistry.completeRun(SOURCE, { exitCode: 0 });
    scheduleFromSettledRun(SOURCE);
    assert.deepEqual(scheduledMessagesDb.listForSession(userId, SOURCE), []);
  });
});

test('신호를 넣은 기록은 재시작에도 남아, 끝나면 자동 회신이 간다', async () => {
  await withSignalWorld((userId) => {
    recordDeliveredSignal(TARGET, 1, Date.now() - 1_000, { fromSessionId: SOURCE });
    // 재시작: 메모리만 비운다. 데이터베이스의 기록은 남는다.
    simulateSignalStateRestartForTest();
    finishRunWithReply(TARGET, userId, '재시작 뒤에 마쳤습니다');
    scheduleFromSettledRun(TARGET);
    const [reply] = scheduledMessagesDb.listPendingForSession(SOURCE);
    assert.ok(reply, '재시작 뒤에도 회신이 가야 한다');
    assert.match(reply.content, /재시작 뒤에 마쳤습니다$/);
  });
});

test('룸이 받는 신호에는 자동 회신이 없으니 결과를 직접 보내라고 적는다', async () => {
  await withSignalWorld(() => {
    const toRoom = buildSignalContent(SOURCE, 'C-4 결정해 줘', false, ROOM_HOST);
    assert.match(toRoom, new RegExp(`자동 회신이 없습니다.*"@#${shortSessionId(SOURCE)} 결과"`));
    const toSession = buildSignalContent(SOURCE, 'C-4 결정해 줘', false, TARGET);
    assert.match(toSession, /마지막 답이 그쪽에 자동으로 전해집니다/);
  });
});

test('신호가 대화에 들어가지 못하면 "신호로 시작됨" 기록을 남기지 않는다', async () => {
  await withSignalWorld(async (userId) => {
    scheduledMessagesService.schedule({
      userId,
      sessionId: TARGET,
      content: '빌드 확인',
      scheduledFor: new Date(Date.now() - 1_000).toISOString(),
      fromSessionId: SOURCE,
    });
    // 공급자를 쓸 수 없어 실행이 시작되지 않는다.
    const runtime = { hasRuntime: () => false, run: async () => {}, abort: async () => true } as never;
    await dispatchDueScheduledMessages(runtime);
    assert.equal(peekSignalSender(TARGET, Number.POSITIVE_INFINITY), null);

    // 그 뒤 사용자가 직접 시킨 일의 답은 회신으로 나가지 않는다.
    finishRunWithReply(TARGET, userId, '사용자에게 한 답');
    scheduleFromSettledRun(TARGET);
    assert.equal(scheduledMessagesDb.listPendingForSession(SOURCE).length, 0);
  });
});

test('줄 맨 앞의 "@#주소 할 일" 은 그 대화를 바로 부르고, 빈 줄까지만 보낸다', async () => {
  await withSignalWorld((userId) => {
    const now = new Date('2026-12-09T13:00:00Z');
    const text = [
      '정리했습니다.',
      `@#${shortSessionId(TARGET)} C-4 결정을 물을게요.`,
      '근거는 조사-C3C4.md 입니다.',
      '',
      `@빌드봇(#${shortSessionId(OTHER_PROJECT_TARGET)})`,
      '빌드 한 번 돌려 주세요.',
      '',
      '이 줄은 아무 데도 가지 않습니다.',
      '`@#00000000 설명용 예시` 는 보내지 않습니다.',
    ].join('\n');
    assert.deepEqual(parseSignalLines(text, now).map((signal) => [signal.target, signal.task, signal.at.getTime()]), [
      [`#${shortSessionId(TARGET)}`, 'C-4 결정을 물을게요.\n근거는 조사-C3C4.md 입니다.', now.getTime()],
      [`빌드봇(#${shortSessionId(OTHER_PROJECT_TARGET)})`, '빌드 한 번 돌려 주세요.', now.getTime()],
    ]);
    const sent = sendSignalsFromReply({ sessionId: SOURCE, userId, text, previousHop: 0, now });
    assert.deepEqual(sent.map((row) => row.session_id), [TARGET, OTHER_PROJECT_TARGET]);
    assert.match(sent[0].content, /C-4 결정을 물을게요\.\n근거는 조사-C3C4\.md 입니다\.$/);
  });
});

test('"@주소" 는 # 없이 8자리만 적어도 부르고, 여러 대상과 [END] 블록을 함께 받는다', async () => {
  await withSignalWorld((userId) => {
    const now = new Date('2026-12-09T13:00:00Z');
    const target = shortSessionId(TARGET);
    const other = shortSessionId(OTHER_PROJECT_TARGET);
    const text = [
      `@${target}, @빌드봇(${other}) 둘이 같이 봐 주세요.`,
      '',
      '빈 줄 뒤도 내용입니다.',
      '[끝]',
      `@#${target} 이어서 이것만.`,
      '',
      '@에스터 룸 참가자 이름은 신호가 아닙니다.',
    ].join('\n');
    assert.deepEqual(parseSignalLines(text, now).map((signal) => [signal.target, signal.task]), [
      [target, '둘이 같이 봐 주세요.\n\n빈 줄 뒤도 내용입니다.'],
      [`빌드봇(${other})`, '둘이 같이 봐 주세요.\n\n빈 줄 뒤도 내용입니다.'],
      [`#${target}`, '이어서 이것만.'],
    ]);
    const sent = sendSignalsFromReply({ sessionId: SOURCE, userId, text, previousHop: 0, now });
    assert.deepEqual(sent.map((row) => row.session_id), [TARGET, OTHER_PROJECT_TARGET, TARGET]);
  });
});

test('종료 코드 없이 끝난 실행(Codex 의 턴 완료)은 오류가 아니라 마친 것으로 회신한다', async () => {
  await withSignalWorld((userId) => {
    recordDeliveredSignal(TARGET, 1, Date.now() - 1_000, { fromSessionId: SOURCE });
    const run = chatRunRegistry.startRun({ appSessionId: TARGET, provider: 'codex', providerSessionId: null, connection: null, userId });
    assert.ok(run);
    run.writer.send(createNormalizedMessage({ kind: 'text', role: 'assistant', content: '확인했습니다.', sessionId: TARGET, provider: 'codex' }));
    // 런타임이 아니라 기록 정규화가 만든 `complete` — 예전에는 종료 코드가 없었다.
    run.writer.send(createNormalizedMessage({ kind: 'complete', sessionId: TARGET, provider: 'codex' }));
    scheduleFromSettledRun(TARGET);

    const [reply] = scheduledMessagesDb.listPendingForSession(SOURCE);
    assert.ok(reply);
    assert.match(reply.content, /맡긴 일을 마치고 답했습니다\./);
  });
});
