import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions.db.js';

const PROJECT_PATH = '/workspace/pin-tree';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'session-pins-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

function seedFork(id: string, parent: string, projectPath = PROJECT_PATH, provider = 'claude'): void {
  sessionsDb.createForkedSession({
    sessionId: id,
    provider,
    projectPath,
    customName: id,
    providerSessionId: `native-${id}`,
    jsonlPath: `/transcripts/${id}.jsonl`,
    forkedFromSessionId: parent,
    model: null,
    effort: null,
  });
}

test('포크 조상은 같은 프로젝트·provider 의 보관 안 된 부모까지만 거슬러 올라간다', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('root', 'claude', PROJECT_PATH, 'Root');
    seedFork('middle', 'root');
    seedFork('leaf', 'middle');

    assert.deepEqual(sessionsDb.getForkAncestors('leaf').map((ancestor) => ancestor.id).sort(), ['middle', 'root']);
    assert.equal(sessionsDb.getForkAncestors('leaf').find((ancestor) => ancestor.id === 'middle')?.forkedFromSessionId, 'root');
    assert.deepEqual(sessionsDb.getForkAncestors('root'), []);

    // 다른 프로젝트(옮기기)나 다른 provider 의 부모는 트리에 이어 붙이지 않는다.
    seedFork('moved', 'root', '/workspace/elsewhere');
    seedFork('other-provider', 'root', PROJECT_PATH, 'codex');
    assert.deepEqual(sessionsDb.getForkAncestors('moved'), []);
    assert.deepEqual(sessionsDb.getForkAncestors('other-provider'), []);

    // 보관된 부모에서 끊긴다.
    sessionsDb.updateSessionIsArchived('middle', true);
    assert.deepEqual(sessionsDb.getForkAncestors('leaf'), []);
  });
});

test('꼬인 포크 메타데이터의 순환도 끝난다', async () => {
  await withIsolatedDatabase(() => {
    seedFork('cycle-a', 'cycle-b');
    seedFork('cycle-b', 'cycle-a');
    assert.deepEqual(sessionsDb.getForkAncestors('cycle-a').map((ancestor) => ancestor.id), ['cycle-b']);
    assert.deepEqual(sessionsDb.getForkAncestors('missing'), []);
  });
});

test('고정 목록은 최근 고정 순이고 보관된 대화·프로젝트는 뺀다', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('first', 'claude', PROJECT_PATH, 'First');
    sessionsDb.createAppSession('second', 'claude', PROJECT_PATH, 'Second');
    sessionsDb.createAppSession('elsewhere', 'claude', '/workspace/archived-project', 'Elsewhere');
    sessionsDb.setSessionPinnedAt('first', '2026-12-01T00:00:00.000Z');
    sessionsDb.setSessionPinnedAt('second', '2026-12-02T00:00:00.000Z');
    sessionsDb.setSessionPinnedAt('elsewhere', '2026-12-03T00:00:00.000Z');

    const project = projectsDb.getProjectPath('/workspace/archived-project');
    assert.ok(project);
    getConnection().prepare('UPDATE projects SET isArchived = 1 WHERE project_path = ?').run(project.project_path);

    const pinned = sessionsDb.getPinnedSessions();
    assert.deepEqual(pinned.map((row) => row.session_id), ['second', 'first']);
    assert.equal(pinned[0].project_id, projectsDb.getProjectPath(PROJECT_PATH)?.project_id);

    sessionsDb.updateSessionIsArchived('second', true);
    assert.deepEqual(sessionsDb.getPinnedSessions().map((row) => row.session_id), ['first']);
    // 되살리면 고정도 돌아온다.
    sessionsDb.updateSessionIsArchived('second', false);
    assert.deepEqual(sessionsDb.getPinnedSessions().map((row) => row.session_id), ['second', 'first']);
  });
});

test('중복 행을 합칠 때 지워지는 행의 고정이 남는 행으로 옮겨진다', async () => {
  await withIsolatedDatabase(() => {
    const pinnedAt = '2026-12-05T00:00:00.000Z';

    // assignProviderSessionId: 감시기가 먼저 만든 행을 앱 행으로 합친다.
    sessionsDb.createAppSession('app-row', 'claude', PROJECT_PATH, 'App');
    sessionsDb.createSession('native-1', 'claude', PROJECT_PATH, 'Watcher');
    sessionsDb.setSessionPinnedAt('native-1', pinnedAt);
    sessionsDb.assignProviderSessionId('app-row', 'native-1');
    assert.equal(sessionsDb.getSessionById('native-1'), null);
    assert.equal(sessionsDb.getSessionById('app-row')?.pinned_at, pinnedAt);

    // createForkedSession: 포크 전사본을 감시기가 먼저 색인한 경우.
    sessionsDb.createSession('native-fork', 'claude', PROJECT_PATH, 'Watcher fork');
    sessionsDb.setSessionPinnedAt('native-fork', pinnedAt);
    sessionsDb.createForkedSession({
      sessionId: 'fork-row',
      provider: 'claude',
      projectPath: PROJECT_PATH,
      customName: 'Fork',
      providerSessionId: 'native-fork',
      jsonlPath: '/transcripts/fork.jsonl',
      forkedFromSessionId: 'app-row',
      model: null,
      effort: null,
    });
    assert.equal(sessionsDb.getSessionById('native-fork'), null);
    assert.equal(sessionsDb.getSessionById('fork-row')?.pinned_at, pinnedAt);

    // repointSessionToProviderSession: 이미 고정한 행은 제 고정 시각을 지킨다.
    sessionsDb.setSessionPinnedAt('fork-row', '2026-12-06T00:00:00.000Z');
    sessionsDb.createSession('native-new', 'claude', PROJECT_PATH, 'Watcher new');
    sessionsDb.setSessionPinnedAt('native-new', pinnedAt);
    sessionsDb.repointSessionToProviderSession('fork-row', { providerSessionId: 'native-new', jsonlPath: '/transcripts/new.jsonl' });
    assert.equal(sessionsDb.getSessionById('native-new'), null);
    assert.equal(sessionsDb.getSessionById('fork-row')?.pinned_at, '2026-12-06T00:00:00.000Z');

    // 고정 안 된 행으로 repoint 하면 지워지는 행의 고정을 이어받는다.
    sessionsDb.createAppSession('plain', 'claude', PROJECT_PATH, 'Plain');
    sessionsDb.createSession('native-plain', 'claude', PROJECT_PATH, 'Watcher plain');
    sessionsDb.setSessionPinnedAt('native-plain', pinnedAt);
    sessionsDb.repointSessionToProviderSession('plain', { providerSessionId: 'native-plain', jsonlPath: '/transcripts/plain.jsonl' });
    assert.equal(sessionsDb.getSessionById('plain')?.pinned_at, pinnedAt);
  });
});
