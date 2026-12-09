import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, roomsDb, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { dispatchDueScheduledMessages } from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduleFromSettledRun } from '@/modules/scheduled-messages/services/reply-schedules.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import {
  listSignalTargets,
  MAX_SIGNAL_HOPS,
  recordDeliveredSignal,
  resetSignalHopsForTest,
  resolveSignalTarget,
  setSignalWaker,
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
