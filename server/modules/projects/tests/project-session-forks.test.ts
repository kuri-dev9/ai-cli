import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { getProjectSessionsPage, getProjectsWithSessions } from '@/modules/projects/services/projects-with-sessions-fetch.service.js';
import { buildSessionUpsertedEvent } from '@/modules/websocket/index.js';

const PROJECT_PATH = '/workspace/fork-tree';

async function withDatabase(run: () => Promise<void>): Promise<void> {
  const previousPath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'project-session-forks-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  // 빈 파일을 먼저 만들어 개발용 DB 가 복사되어 들어오지 않게 한다.
  await writeFile(process.env.DATABASE_PATH, '');
  try {
    await initializeDatabase();
    await run();
  } finally {
    closeConnection();
    if (previousPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
}

function seedFork(id: string, parent: string): void {
  sessionsDb.createForkedSession({
    sessionId: id, provider: 'claude', projectPath: PROJECT_PATH, customName: id,
    providerSessionId: `native-${id}`, jsonlPath: `/transcripts/${id}.jsonl`, forkedFromSessionId: parent,
    model: null, effort: null,
  });
}

test('프로젝트 페이지는 페이지 밖 조상만 싣고, 조상은 페이지 개수에 세지 않는다', async () => {
  await withDatabase(async () => {
    sessionsDb.createAppSession('parent', 'claude', PROJECT_PATH, 'Original');
    seedFork('child', 'parent');
    seedFork('grandchild', 'child');
    for (const [index, id] of ['parent', 'child', 'grandchild'].entries()) {
      getConnection().prepare('UPDATE sessions SET updated_at = ? WHERE session_id = ?')
        .run(`2026-10-18T0${index}:00:00.000Z`, id);
    }
    sessionsDb.setSessionPinnedAt('child', '2026-12-01T00:00:00.000Z');

    const [project] = await getProjectsWithSessions({ skipSynchronization: true, sessionsLimit: 1 });
    assert.deepEqual(project.sessions.map((session) => session.id), ['grandchild']);
    assert.deepEqual(project.sessionMeta, { total: 3, hasMore: true });
    assert.equal(project.sessions[0].forkedFromSessionId, 'child');
    assert.deepEqual(project.sessions[0].forkAncestors.map((ancestor) => ancestor.id).sort(), ['child', 'parent']);
    assert.equal(project.sessions[0].isPinned, false);

    // 같은 페이지에 있는 부모는 조상 목록에서 빠진다.
    const both = await getProjectSessionsPage(project.projectId, { limit: 2, offset: 0 });
    assert.deepEqual(both.sessions.map((session) => session.id), ['grandchild', 'child']);
    assert.deepEqual(both.sessions[0].forkAncestors.map((ancestor) => ancestor.id), ['parent']);
    assert.equal(both.sessions[1].isPinned, true);

    const last = await getProjectSessionsPage(project.projectId, { limit: 1, offset: 2 });
    assert.deepEqual(last.sessions.map((session) => session.id), ['parent']);
    assert.deepEqual(last.sessions[0].forkAncestors, []);
    assert.equal(last.sessionMeta.hasMore, false);
  });
});

test('세션 갱신 알림도 포크 부모·조상·고정 여부를 싣는다', async () => {
  await withDatabase(async () => {
    sessionsDb.createAppSession('parent', 'claude', PROJECT_PATH, 'Original');
    seedFork('child', 'parent');
    sessionsDb.setSessionPinnedAt('child', '2026-12-01T00:00:00.000Z');

    const event = await buildSessionUpsertedEvent('child');
    assert.equal(event?.session.forkedFromSessionId, 'parent');
    assert.deepEqual(event?.session.forkAncestors.map((ancestor) => ancestor.id), ['parent']);
    assert.equal(event?.session.isPinned, true);
    assert.ok(projectsDb.getProjectPath(PROJECT_PATH));
  });
});
