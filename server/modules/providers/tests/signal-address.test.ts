import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, roomsDb, sessionsDb } from '@/modules/database/index.js';
import { buildSelfAddressLineForSession } from '@/modules/providers/services/signal-address.service.js';

test('AI 에게 알려 주는 자기 주소는 보통 대화면 그 대화, 룸 참가자면 룸의 주소다', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'signal-address-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    sessionsDb.createAppSession('aaaaaaaa-0000-4000-8000-111111111111', 'claude', '/work', '보통 대화');
    sessionsDb.createAppSession('bbbbbbbb-0000-4000-8000-222222222222', 'claude', '/work', '룸');
    sessionsDb.createAppSession('cccccccc-0000-4000-8000-333333333333', 'codex', '/work', '참가자');
    roomsDb.createRoom(
      { roomId: 'r1', hostSessionId: 'bbbbbbbb-0000-4000-8000-222222222222', projectPath: '/work', permissionMode: 'ask', maxAutoTurns: 6 },
      [{ participant_id: 'p1', session_id: 'cccccccc-0000-4000-8000-333333333333', provider: 'codex', model: null, claude_account_id: null, display_name: '참가자', role_name: '검토', role_prompt: '', persona: '', status: 'active', position: 0 }],
    );

    assert.match(buildSelfAddressLineForSession('aaaaaaaa-0000-4000-8000-111111111111') ?? '', /conversation's own address is "#11111111"/);
    assert.match(buildSelfAddressLineForSession('cccccccc-0000-4000-8000-333333333333') ?? '', /room's own address is "#22222222"/);
    assert.match(buildSelfAddressLineForSession('bbbbbbbb-0000-4000-8000-222222222222') ?? '', /room's own address is "#22222222"/);
    assert.equal(buildSelfAddressLineForSession(null), null);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
