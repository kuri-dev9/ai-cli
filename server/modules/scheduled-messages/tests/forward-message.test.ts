import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, roomsDb, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { dispatchDueScheduledMessages } from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';

const TARGET = '22222222-2222-4222-8222-bbbbbbbbbbbb';
const ROOM_HOST = '44444444-4444-4444-8444-dddddddddddd';
const ROOM_MEMBER = '55555555-5555-4555-8555-eeeeeeeeeeee';
const IMAGE = { path: path.join(getGlobalImageAssetsDir(), 'shot.png'), name: 'shot.png', mimeType: 'image/png' };

async function withWorld(run: (userId: number) => Promise<void>): Promise<void> {
  const previous = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'forward-message-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('mover', 'hash');
    sessionsDb.createAppSession(TARGET, 'claude', '/work/alpha', '받는 대화');
    sessionsDb.createAppSession(ROOM_HOST, 'claude', '/work/alpha', '팀 룸');
    sessionsDb.createAppSession(ROOM_MEMBER, 'claude', '/work/alpha', '룸 참가자');
    roomsDb.createRoom(
      { roomId: 'room-1', hostSessionId: ROOM_HOST, projectPath: '/work/alpha', permissionMode: 'ask', maxAutoTurns: 6 },
      [
        { participant_id: 'p-host', session_id: ROOM_HOST, provider: 'claude', model: null, claude_account_id: null, display_name: '방장', role_name: '방장', role_prompt: '', persona: '', status: 'active', position: 0 },
        { participant_id: 'p-member', session_id: ROOM_MEMBER, provider: 'claude', model: null, claude_account_id: null, display_name: '참가자', role_name: '검토', role_prompt: '', persona: '', status: 'active', position: 1 },
      ],
    );
    await run(Number(user.id));
  } finally {
    chatRunRegistry.clearAll();
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

function createRuntime(runs: Array<{ command: string; images: unknown }>, aborts: string[] = []) {
  return {
    hasRuntime: () => true,
    run: async (_provider: string, command: string, options: Record<string, unknown>) => {
      runs.push({ command, images: options.images });
    },
    abort: async (_provider: string, sessionId: string) => {
      aborts.push(sessionId);
      return true;
    },
  } as never;
}

test('글과 그림을 머리말 없이 그대로 받는 대화에 넣는다', async () => {
  await withWorld(async (userId) => {
    scheduledMessagesService.forward({ userId, sessionId: TARGET, content: '이거 고쳐줘', attachments: [IMAGE] });
    const runs: Array<{ command: string; images: unknown }> = [];
    await dispatchDueScheduledMessages(createRuntime(runs));
    assert.equal(runs.length, 1);
    assert.equal(runs[0].command, '이거 고쳐줘');
    assert.equal((runs[0].images as Array<{ path: string }>)[0].path, IMAGE.path);
  });
});

test('글 없이 그림만 있어도 옮긴다', async () => {
  await withWorld(async (userId) => {
    scheduledMessagesService.forward({ userId, sessionId: TARGET, content: '', attachments: [IMAGE] });
    const runs: Array<{ command: string; images: unknown }> = [];
    await dispatchDueScheduledMessages(createRuntime(runs));
    assert.equal((runs[0].images as unknown[]).length, 1);
  });
});

test('받는 대화가 일하는 중이면 끊지 않고 기다린다', async () => {
  await withWorld(async (userId) => {
    assert.ok(chatRunRegistry.startRun({ appSessionId: TARGET, provider: 'claude', providerSessionId: null, connection: null, userId }));
    scheduledMessagesService.forward({ userId, sessionId: TARGET, content: '나중에', attachments: [] });
    const runs: Array<{ command: string; images: unknown }> = [];
    const aborts: string[] = [];
    await dispatchDueScheduledMessages(createRuntime(runs, aborts));
    assert.deepEqual(runs, []);
    assert.deepEqual(aborts, []);
    assert.equal(scheduledMessagesDb.listPendingForUser(userId).length, 1);
  });
});

test('룸에는 예약 표시 없이 첨부째 올린다', async () => {
  await withWorld(async (userId) => {
    scheduledMessagesService.forward({ userId, sessionId: ROOM_HOST, content: '룸에서 봐줘', attachments: [IMAGE] });
    await dispatchDueScheduledMessages(createRuntime([]));
    const message = roomsDb.listMessages('room-1').find((row) => row.speaker === 'user');
    assert.equal(message?.text, '룸에서 봐줘');
    assert.match(String(message?.attachments), /shot\.png/);
  });
});

test('저장소 밖 첨부, 빈 글, 룸 참가자 세션은 거절한다', async () => {
  await withWorld(async (userId) => {
    assert.throws(() => scheduledMessagesService.forward({ userId, sessionId: TARGET, content: 'x', attachments: [{ path: '/etc/passwd' }] }), /attachments/);
    assert.throws(() => scheduledMessagesService.forward({ userId, sessionId: TARGET, content: ' ', attachments: [] }), /nothing/);
    assert.throws(() => scheduledMessagesService.forward({ userId, sessionId: ROOM_MEMBER, content: 'x' }), /cannot receive/);
  });
});
