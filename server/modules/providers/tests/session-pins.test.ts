import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import providerRouter from '@/modules/providers/provider.routes.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { AppError } from '@/shared/utils.js';

const PROJECT_PATH = '/workspace/pins';

type PinnedItem = {
  sessionId: string;
  isPinned: boolean;
  forkedFromSessionId: string | null;
  forkAncestors: Array<{ id: string }>;
};

async function withProviderServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'session-pins-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  // 빈 파일을 먼저 만들어 개발용 DB 가 복사되어 들어오지 않게 한다.
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  const app = express().use(express.json()).use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

async function putPin(baseUrl: string, sessionId: string, body: unknown) {
  const response = await fetch(`${baseUrl}/api/providers/sessions/${sessionId}/pin`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, payload: await response.json() as { data?: { sessionId: string; isPinned: boolean }; error?: { code: string } } };
}

async function listPinned(baseUrl: string): Promise<PinnedItem[]> {
  const payload = await fetch(`${baseUrl}/api/providers/sessions/pinned`).then((response) => response.json()) as { data: { sessions: PinnedItem[] } };
  return payload.data.sessions;
}

test('고정·해제가 고정 목록에 반영되고, 다시 고정해도 순서가 바뀌지 않는다', async () => {
  await withProviderServer(async (baseUrl) => {
    sessionsDb.createAppSession('root', 'claude', PROJECT_PATH, 'Root');
    sessionsDb.createForkedSession({
      sessionId: 'child', provider: 'claude', projectPath: PROJECT_PATH, customName: 'Child',
      providerSessionId: 'native-child', jsonlPath: '/transcripts/child.jsonl', forkedFromSessionId: 'root',
      model: null, effort: null,
    });

    const first = await putPin(baseUrl, 'root', { isPinned: true });
    assert.equal(first.status, 200);
    assert.deepEqual(first.payload.data, { sessionId: 'root', isPinned: true });
    assert.deepEqual((await listPinned(baseUrl)).map((item) => item.sessionId), ['root']);

    // 시각이 겹치지 않도록 잠깐 기다린다.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await putPin(baseUrl, 'child', { isPinned: true });
    const pinned = await listPinned(baseUrl);
    assert.deepEqual(pinned.map((item) => item.sessionId), ['child', 'root']);
    assert.equal(pinned[0].forkedFromSessionId, 'root');
    assert.deepEqual(pinned[0].forkAncestors.map((ancestor) => ancestor.id), ['root']);
    assert.ok(pinned.every((item) => item.isPinned));

    // 이미 고정한 대화를 다시 고정해도 맨 위로 올라가지 않는다.
    await putPin(baseUrl, 'root', { isPinned: true });
    assert.deepEqual((await listPinned(baseUrl)).map((item) => item.sessionId), ['child', 'root']);

    // 최근 목록에도 고정 여부와 포크 부모가 실린다.
    const recent = sessionsService.listRecentSessions(20, 0);
    const recentChild = recent.conversations.find((conversation) => conversation.sessionId === 'child');
    assert.equal(recentChild?.isPinned, true);
    assert.equal(recentChild?.forkedFromSessionId, 'root');

    const unpinned = await putPin(baseUrl, 'child', { isPinned: false });
    assert.deepEqual(unpinned.payload.data, { sessionId: 'child', isPinned: false });
    assert.deepEqual((await listPinned(baseUrl)).map((item) => item.sessionId), ['root']);
  });
});

test('보관된 대화는 고정할 수 없고 잘못된 요청은 400·404 로 거절한다', async () => {
  await withProviderServer(async (baseUrl) => {
    sessionsDb.createAppSession('archived', 'claude', PROJECT_PATH, 'Archived');
    sessionsDb.updateSessionIsArchived('archived', true);

    const conflict = await putPin(baseUrl, 'archived', { isPinned: true });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.payload.error?.code, 'SESSION_ARCHIVED');
    // 해제는 보관된 대화에도 받는다.
    assert.equal((await putPin(baseUrl, 'archived', { isPinned: false })).status, 200);

    const invalid = await putPin(baseUrl, 'archived', { isPinned: 'yes' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.payload.error?.code, 'INVALID_SESSION_PIN');

    const missing = await putPin(baseUrl, 'missing', { isPinned: true });
    assert.equal(missing.status, 404);
  });
});
