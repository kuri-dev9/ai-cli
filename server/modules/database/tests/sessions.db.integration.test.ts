import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions.db.js';
import { DEFAULT_SESSION_AUTO_COMPACT_TOKENS } from '@/shared/auto-compact.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'sessions-db-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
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

test('session archive queries hide archived rows from active project views', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-active', 'claude', '/workspace/demo-project', 'Active Session');
    sessionsDb.createSession('session-archived', 'claude', '/workspace/demo-project', 'Archived Session');
    sessionsDb.updateSessionIsArchived('session-archived', true);

    const activeSessions = sessionsDb.getAllSessions();
    const archivedSessions = sessionsDb.getArchivedSessions();
    const activeProjectSessions = sessionsDb.getSessionsByProjectPath('/workspace/demo-project');
    const allProjectSessions = sessionsDb.getSessionsByProjectPathIncludingArchived('/workspace/demo-project');

    assert.deepEqual(activeSessions.map((session) => session.session_id), ['session-active']);
    assert.deepEqual(archivedSessions.map((session) => session.session_id), ['session-archived']);
    assert.deepEqual(activeProjectSessions.map((session) => session.session_id), ['session-active']);
    assert.deepEqual(
      allProjectSessions.map((session) => session.session_id).sort(),
      ['session-active', 'session-archived'],
    );
    assert.equal(sessionsDb.countSessionsByProjectPath('/workspace/demo-project'), 1);
  });
});

test('createSession reactivates archived rows when the session becomes active again', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('session-reused', 'claude', '/workspace/demo-project', 'First Name');
    sessionsDb.updateSessionIsArchived('session-reused', true);

    sessionsDb.createSession('session-reused', 'claude', '/workspace/demo-project', 'Updated Name');

    const activeSessions = sessionsDb.getAllSessions();
    const archivedSessions = sessionsDb.getArchivedSessions();
    const restoredSession = sessionsDb.getSessionById('session-reused');

    assert.equal(activeSessions.length, 1);
    assert.equal(activeSessions[0]?.session_id, 'session-reused');
    assert.equal(activeSessions[0]?.custom_name, 'Updated Name');
    assert.equal(archivedSessions.length, 0);
    assert.equal(restoredSession?.isArchived, 0);
  });
});

test("createSession leaves an archived row archived when the transcript has not changed", async () => {
  await withIsolatedDatabase(() => {
    const createdAt = "2026-07-18T09:00:00.000Z";
    const updatedAt = "2026-07-18T10:00:00.000Z";
    const jsonlPath = "/transcripts/session-untouched.jsonl";

    sessionsDb.createSession("session-untouched", "claude", "/workspace/demo-project", "A Name", createdAt, updatedAt, jsonlPath);
    sessionsDb.updateSessionIsArchived("session-untouched", true);

    // A full rescan re-indexes every transcript created since the last scan,
    // changed or not, and hands over the timestamps the file still carries.
    sessionsDb.createSession("session-untouched", "claude", "/workspace/demo-project", "A Name", createdAt, updatedAt, jsonlPath);

    assert.equal(sessionsDb.getSessionById("session-untouched")?.isArchived, 1);
    assert.equal(sessionsDb.getArchivedSessions().length, 1);
    assert.equal(sessionsDb.getAllSessions().length, 0);

    // Actually writing to the session again still brings it back.
    sessionsDb.createSession("session-untouched", "claude", "/workspace/demo-project", "A Name", createdAt, "2026-07-18T11:00:00.000Z", jsonlPath);

    assert.equal(sessionsDb.getSessionById("session-untouched")?.isArchived, 0);
  });
});

test("the upsert path counts an omitted timestamp as activity", async () => {
  await withIsolatedDatabase(() => {
    // An app-created row carries no provider id, so indexing it takes the
    // INSERT ... ON CONFLICT branch rather than the UPDATE above. Its
    // updated_at is CURRENT_TIMESTAMP, which resolves to whole seconds, so a
    // call in the same second is not *newer* -- the omitted timestamp itself
    // has to be what reactivates the row.
    sessionsDb.createAppSession("session-legacy", "claude", "/workspace/demo-project");
    sessionsDb.updateSessionIsArchived("session-legacy", true);

    sessionsDb.createSession("session-legacy", "claude", "/workspace/demo-project", "Indexed Name");

    assert.equal(sessionsDb.getSessionById("session-legacy")?.isArchived, 0);
  });
});

test("the upsert path leaves an archived row alone for a transcript older than it", async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession("session-stale", "claude", "/workspace/demo-project");
    sessionsDb.updateSessionIsArchived("session-stale", true);

    sessionsDb.createSession("session-stale", "claude", "/workspace/demo-project", "Indexed Name", "2026-07-18T09:00:00.000Z", "2026-07-18T10:00:00.000Z", "/transcripts/session-stale.jsonl");

    assert.equal(sessionsDb.getSessionById("session-stale")?.isArchived, 1);
  });
});


test('repository reads normalize SQLite UTC timestamps to ISO strings', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('session-timezone', 'claude', '/workspace/demo-project');

    const row = sessionsDb.getSessionById('session-timezone');
    assert.ok(row?.created_at.endsWith('Z'));
    assert.ok(row?.updated_at.endsWith('Z'));
    assert.match(row?.created_at ?? '', /^\d{4}-\d{2}-\d{2}T/);
    assert.match(row?.updated_at ?? '', /^\d{4}-\d{2}-\d{2}T/);
  });
});

test('recent sessions are globally ordered, paginated, and limited to visible conversations', async () => {
  await withIsolatedDatabase(() => {
    const fixtures: Array<Parameters<typeof sessionsDb.createSession>> = [
      ['session-oldest', 'claude', '/workspace/project-a', 'Oldest', '2026-07-18T09:00:00.000Z', '2026-07-18T10:00:00.000Z'],
      ['session-newest', 'codex', '/workspace/project-b', 'Newest', '2026-07-18T11:00:00.000Z', '2026-07-18T12:00:00.900Z'],
      ['session-same-second', 'claude', '/workspace/project-a', 'Same second, slightly older', '2026-07-18T12:00:00.000Z', '2026-07-18T12:00:00.100Z'],
      ['session-middle', 'claude', '/workspace/project-a', 'Middle', '2026-07-18T10:00:00.000Z', '2026-07-18T11:00:00.000Z'],
      ['session-archived', 'claude', '/workspace/project-a', 'Archived session', '2026-07-18T13:00:00.000Z', '2026-07-18T13:00:00.000Z'],
      ['session-hidden-project', 'claude', '/workspace/project-hidden', 'Archived project session', '2026-07-18T14:00:00.000Z', '2026-07-18T14:00:00.000Z'],
    ];
    fixtures.forEach((fixture) => sessionsDb.createSession(...fixture));

    sessionsDb.updateSessionIsArchived('session-archived', true);
    projectsDb.updateProjectIsArchived('/workspace/project-hidden', true);

    const firstPage = sessionsDb.getRecentSessionsPage(2, 0);
    const secondPage = sessionsDb.getRecentSessionsPage(2, 2);

    assert.equal(firstPage.total, 4);
    assert.deepEqual(
      firstPage.sessions.map((session) => session.session_id),
      ['session-newest', 'session-same-second'],
    );
    assert.equal(secondPage.total, 4);
    assert.deepEqual(
      secondPage.sessions.map((session) => session.session_id),
      ['session-middle', 'session-oldest'],
    );
  });
});

test('recent sessions skip excluded folders exactly, keeping siblings and other-case paths', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession('inside', 'claude', '/work/quiet/run-1', 'Inside', '2026-10-01T09:00:00.000Z', '2026-10-01T09:00:00.000Z');
    sessionsDb.createSession('folder-itself', 'claude', '/work/quiet', 'Itself', '2026-10-01T10:00:00.000Z', '2026-10-01T10:00:00.000Z');
    sessionsDb.createSession('sibling', 'claude', '/work/quiet-v2', 'Sibling', '2026-10-01T11:00:00.000Z', '2026-10-01T11:00:00.000Z');
    // LIKE 였다면 대소문자를 무시해 이것까지 빠진다.
    sessionsDb.createSession('other-case', 'claude', '/work/QUIET/run-2', 'Other case', '2026-10-01T12:00:00.000Z', '2026-10-01T12:00:00.000Z');
    sessionsDb.createSession('underscore', 'claude', '/work/a_b/run', 'Underscore', '2026-10-01T13:00:00.000Z', '2026-10-01T13:00:00.000Z');

    const page = sessionsDb.getRecentSessionsPage(10, 0, ['/work/quiet/', '/work/axb', '/']);

    assert.deepEqual(
      page.sessions.map((session) => session.session_id),
      ['underscore', 'other-case', 'sibling'],
    );
    assert.equal(page.total, 3);
  });
});

test('getLastActivityByProjectPath aggregates the newest session per project and provider', async () => {
  await withIsolatedDatabase(() => {
    // 같은 프로젝트에 provider 두 개. codex 쪽이 더 최근이다.
    sessionsDb.createSession(
      'claude-old', 'claude', '/workspace/demo-project', 'Old', '2026-09-01T10:00:00.000Z', '2026-09-01T10:00:00.000Z',
    );
    sessionsDb.createSession(
      'claude-new', 'claude', '/workspace/demo-project', 'New', '2026-09-02T10:00:00.000Z', '2026-09-02T10:00:00.000Z',
    );
    sessionsDb.createSession(
      'codex-new', 'codex', '/workspace/demo-project', 'Codex', '2026-09-03T10:00:00.000Z', '2026-09-03T10:00:00.000Z',
    );
    // 보관된 세션은 목록에서 빠지므로 집계에서도 빠져야 한다.
    sessionsDb.createSession(
      'claude-archived', 'claude', '/workspace/demo-project', 'Archived', '2026-09-09T10:00:00.000Z', '2026-09-09T10:00:00.000Z',
    );
    sessionsDb.updateSessionIsArchived('claude-archived', true);
    // 다른 프로젝트의 세션이 섞이지 않는지.
    sessionsDb.createSession(
      'other', 'claude', '/workspace/other-project', 'Other', '2026-09-05T10:00:00.000Z', '2026-09-05T10:00:00.000Z',
    );

    const aggregates = sessionsDb.getLastActivityByProjectPath();
    const byKey = new Map(aggregates.map((row) => [`${row.project_path}|${row.provider}`, row.last_activity]));

    assert.equal(byKey.get('/workspace/demo-project|claude'), '2026-09-02T10:00:00.000Z');
    assert.equal(byKey.get('/workspace/demo-project|codex'), '2026-09-03T10:00:00.000Z');
    assert.equal(byKey.get('/workspace/other-project|claude'), '2026-09-05T10:00:00.000Z');
    assert.equal(aggregates.length, 3);
  });
});

test('새 세션은 토큰 기준이 기본값으로 켜져 있고, 끄면 끈 채로 남는다', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('session-app', 'claude', '/workspace/demo-project');
    sessionsDb.createSession('session-cli', 'claude', '/workspace/demo-project');

    assert.equal(sessionsDb.getAutoCompactState('session-app')?.tokens, DEFAULT_SESSION_AUTO_COMPACT_TOKENS);
    assert.equal(sessionsDb.getAutoCompactState('session-app')?.everyTurns, 0);
    assert.equal(sessionsDb.getAutoCompactState('session-cli')?.tokens, DEFAULT_SESSION_AUTO_COMPACT_TOKENS);

    sessionsDb.setAutoCompactSettings('session-cli', { tokens: 0 });
    sessionsDb.createSession('session-cli', 'claude', '/workspace/demo-project');
    assert.equal(sessionsDb.getAutoCompactState('session-cli')?.tokens, 0);
  });
});
