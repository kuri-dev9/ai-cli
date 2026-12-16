import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';
import express from 'express';

import { createProjectLockGate, ensureDeviceId, readDeviceId, readGroupAssignments } from '../project-lock-gate.service.js';
import { createProjectLocksService } from '../project-locks.service.js';

const PROJECTS = [
  { project_id: 'proj-outer', project_path: '/work/outer' },
  { project_id: 'proj-inner', project_path: '/work/outer/inner' },
  { project_id: 'proj-tree', project_path: '/work/outer-worktrees/fix' },
  { project_id: 'proj-other', project_path: '/work/other' },
];
const SESSIONS: Record<string, string> = { 'sess-outer': '/work/outer', 'sess-other': '/work/other', 'sess-member': '/work/other' };

function setup(assignments: Record<string, string> = {}, initial: string | null = null) {
  let raw = initial;
  let announced = 0;
  const clock = { now: 0 };
  const service = createProjectLocksService({
    readState: () => raw,
    writeState: (value) => { raw = value; },
    listProjects: () => PROJECTS,
    readGroupAssignments: () => assignments,
    // sess-member 는 sess-other 가 방장인 룸의 참가자다. 앞에 cli- 가 붙은 것은 CLI 가 붙인 다른 이름이다.
    findConversation: (input) => {
      const id = input.replace(/^cli-/, '');
      const keys = id === 'sess-member' ? ['session:sess-member', 'session:sess-other'] : [`session:${id}`];
      return SESSIONS[id] ? { path: SESSIONS[id], lockKeys: keys } : null;
    },
    hashPassword: async (password) => `hash:${password}`,
    comparePassword: async (password, hash) => hash === `hash:${password}`,
    isAccountPassword: async (password) => password === 'login-password',
    announceChange: () => { announced += 1; },
    now: () => clock.now,
  });
  return { service, clock, raw: () => raw, setRaw: (value: string) => { raw = value; }, announced: () => announced };
}

async function locked(...keys: string[]) {
  const context = setup({ 'proj-other': 'g-1' });
  for (const key of keys) await context.service.lock('owner', key, 'lock-pass');
  return context;
}

test('로그인 비밀번호나 짧은 비밀번호로는 잠글 수 없고, 이미 잠근 것을 덧씌울 수 없다', async () => {
  const { service } = setup();
  await assert.rejects(service.lock('mac', 'project:proj-outer', 'login-password'), { code: 'LOCK_PASSWORD_SAME_AS_ACCOUNT' });
  await assert.rejects(service.lock('mac', 'project:proj-outer', '123'), { code: 'LOCK_PASSWORD_TOO_SHORT' });
  await service.lock('mac', 'project:proj-outer', 'lock-pass');
  await assert.rejects(service.lock('phone', 'project:proj-outer', 'other-pass'), { code: 'LOCK_EXISTS' });
  // 잠긴 프로젝트 안의 대화를 남이 따로 잠그면 주인이 못 연다.
  await assert.rejects(service.lock('phone', 'session:sess-outer', 'other-pass'), { code: 'PROJECT_LOCKED' });
});

test('잠금마다 비밀번호가 다르고, 잠근 브라우저는 계속 쓸 수 있다', async () => {
  const { service } = setup();
  await service.lock('mac', 'project:proj-outer', 'mac-pass');
  await service.lock('phone', 'project:proj-other', 'phone-pass');
  assert.deepEqual([...service.getView('mac')!.lockKeys.keys()], ['proj-other']);
  assert.deepEqual([...service.getView('phone')!.lockKeys.keys()], ['proj-outer', 'proj-tree']);
  await assert.rejects(service.unlock('mac', 'project:proj-other', 'mac-pass'), { code: 'LOCK_PASSWORD_WRONG' });
  await service.unlock('mac', 'project:proj-other', 'phone-pass');
  assert.equal(service.getView('mac'), null);
});

test('대화만 잠그면 그 대화와 그 룸의 참가자만 닫힌다', async () => {
  const { service } = setup();
  await assert.rejects(service.lock('mac', 'session:cli-sess-other', 'lock-pass'), { code: 'INVALID_LOCK_KEY' });
  await service.lock('mac', 'session:sess-other', 'lock-pass');
  const view = service.getView('phone')!;
  assert.ok(view.isIdLocked('sess-other'));
  assert.ok(view.isIdLocked('cli-sess-other'));
  assert.equal(view.sessionLockKey('sess-member'), 'session:sess-other');
  assert.ok(!view.isIdLocked('proj-other'));
  assert.ok(!view.isIdLocked('sess-outer'));
  assert.ok(!view.isPathLocked('/work/other/a.ts'));
  assert.ok(view.holdsLockedSession('proj-other'));
  assert.ok(!view.holdsLockedSession('proj-outer'));
});

test('예전처럼 비밀번호 하나로 잠근 것은 그 비밀번호로 열린다', async () => {
  const { service } = setup({}, JSON.stringify({
    passwordHash: 'hash:old-pass', locks: ['project:proj-outer'], grants: { mac: ['project:proj-outer'] },
  }));
  assert.equal(service.getView('mac'), null);
  await service.unlock('phone', 'project:proj-outer', 'old-pass');
  assert.equal(service.getView('phone'), null);
});

test('ac.sh 가 부르는 스크립트는 고른 잠금만 없애고 예전 형식도 읽는다', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'project-locks-'));
  const file = path.join(directory, 'auth.db');
  const db = new Database(file);
  try {
    db.exec(`CREATE TABLE app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE projects (project_id TEXT, project_path TEXT, custom_project_name TEXT);
      CREATE TABLE sessions (session_id TEXT, project_path TEXT, custom_name TEXT);
      INSERT INTO projects VALUES ('p1', '/work/secret', NULL);
      INSERT INTO sessions VALUES ('s1', '/work/open', '비밀 대화');`);
    db.prepare("INSERT INTO app_config VALUES ('project_locks', ?)").run(JSON.stringify({
      passwordHash: 'hash:old', locks: ['project:p1', 'session:s1'], grants: { mac: ['project:p1', 'session:s1'], phone: ['project:p1'] },
    }));
    const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/project-locks.mjs', ...args], {
      encoding: 'utf8', env: { ...process.env, DATABASE_PATH: file },
    });
    const list = run('list').stdout;
    assert.match(list, /1\. 프로젝트 {2}secret/);
    assert.match(list, /2\. 세션 {2}비밀 대화/);
    assert.equal(run('remove', '0').status, 1);
    assert.equal(run('remove', '9').status, 1);
    assert.equal(run('remove', '1').status, 0);
    const row = db.prepare("SELECT value FROM app_config WHERE key = 'project_locks'").get() as { value: string };
    assert.deepEqual(JSON.parse(row.value), { locks: { 'session:s1': 'hash:old' }, grants: { mac: ['session:s1'] } });
    assert.equal(run('remove', 'all').status, 0);
    assert.equal(run('list').status, 3);
  } finally {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('서버 밖에서 잠금을 없애면 바로 열리고 화면에 알린다', async () => {
  const { service, setRaw, announced } = await locked('project:proj-outer');
  assert.ok(service.getView('phone'));
  const before = announced();
  setRaw(JSON.stringify({ locks: {}, grants: {} }));
  assert.equal(service.getView('phone'), null);
  assert.equal(announced(), before + 1);
});

test('푼 브라우저에서만 열리고, 다시 잠글 때까지 남는다', async () => {
  const { service, clock } = await locked('project:proj-outer');
  assert.ok(service.getView('mac')?.isIdLocked('sess-outer'));
  await service.unlock('mac', 'project:proj-outer', 'lock-pass');
  clock.now += 365 * 24 * 60 * 60 * 1000;
  assert.equal(service.getView('mac'), null);
  assert.ok(service.getView('phone'));

  service.relock('mac', 'project:proj-outer');
  assert.ok(service.getView('mac'));
});

test('바깥을 잠가도 안쪽 프로젝트는 열려 있고, 워크트리는 함께 잠긴다', async () => {
  const view = (await locked('project:proj-outer')).service.getView('mac');
  assert.deepEqual([...view!.lockKeys], [['proj-outer', 'project:proj-outer'], ['proj-tree', 'project:proj-outer']]);
  assert.ok(view!.isPathLocked('/work/outer/src/../src/a.ts'));
  assert.ok(!view!.isPathLocked('/work/outer/inner/a.ts'));
  assert.ok(!view!.isPathLocked('/work/outer-notes/a.ts'));
  // 안쪽에 열린 프로젝트가 있는 폴더를 통째로 빼면 그 대화까지 사라진다.
  assert.deepEqual(view!.excludableFolders, ['/work/outer-worktrees/fix']);
});

test('그룹을 잠그면 안의 프로젝트가 잠기고, 빼내는 변경은 드러난다', async () => {
  const { service } = await locked('group:g-1');
  assert.deepEqual([...service.getView('mac')!.lockKeys], [['proj-other', 'group:g-1']]);
  assert.ok(service.wouldExpose('mac', {}));
  assert.ok(!service.wouldExpose('mac', { 'proj-other': 'g-1', 'proj-inner': 'g-1' }));
  await service.unlock('mac', 'group:g-1', 'lock-pass');
  assert.ok(!service.wouldExpose('mac', {}));
  assert.deepEqual(readGroupAssignments({ groups: [], assignments: { 'proj-other': 'g-1' } }), {});
});

test('여러 번 틀리면 맞는 비밀번호도 잠시 받지 않는다', async () => {
  const { service, clock } = await locked('project:proj-outer');
  for (let index = 0; index < 5; index += 1) {
    await assert.rejects(service.unlock('mac', 'project:proj-outer', 'x'), { code: 'LOCK_PASSWORD_WRONG' });
  }
  await assert.rejects(service.unlock('mac', 'project:proj-outer', 'lock-pass'), { code: 'LOCK_TOO_MANY_ATTEMPTS' });
  clock.now += 30_000;
  await service.unlock('mac', 'project:proj-outer', 'lock-pass');
  assert.equal(service.getView('mac'), null);
});

test('비밀번호를 바꾸면 풀어 둔 다른 브라우저는 다시 잠긴다', async () => {
  const { service } = await locked('project:proj-outer');
  await service.unlock('mac', 'project:proj-outer', 'lock-pass');
  await assert.rejects(service.setPassword('mac', 'project:proj-outer', '틀림', 'next-pass'), { code: 'LOCK_PASSWORD_WRONG' });
  await service.setPassword('phone', 'project:proj-outer', 'lock-pass', 'next-pass');
  assert.ok(service.getView('mac'));
  assert.equal(service.getView('phone'), null);
});

test('잠긴 프로젝트로 가는 요청을 막고 목록에서 내용을 뺀다', async () => {
  const { service, raw } = await locked('project:proj-outer');
  const gate = createProjectLockGate(service);
  const app = express();
  app.use(express.json());
  app.use('/api', gate.guardRequest);
  app.get('/api/auth/status', (_req, res) => { res.json({}); });
  app.post('/api/project-locks/unlock', async (req, res) => {
    await service.unlock(ensureDeviceId(req, res), 'project:proj-outer', 'lock-pass');
    res.json({});
  });
  app.get('/api/projects', (_req, res) => {
    res.json(PROJECTS.map((project) => ({ projectId: project.project_id, displayName: project.project_id, sessions: [{ id: 's', summary: '비밀' }] })));
  });
  app.get('/api/providers/sessions/recent', (req, res) => {
    res.json({ data: { exclude: req.query.exclude, at: new Date(0), conversations: [{ sessionId: 'sess-outer' }, { sessionId: 'sess-other' }] } });
  });
  app.get('/api/providers/search/sessions', (_req, res) => {
    res.write(`event: result\ndata: ${JSON.stringify({ projectResult: { projectId: 'proj-outer' } })}\n\n`);
    res.write(`event: title-results\ndata: ${JSON.stringify({ titleResults: [{ sessionId: 'sess-outer' }, { sessionId: 'sess-other' }] })}\n\n`);
    res.end();
  });
  app.use((error: { statusCode?: number }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error.statusCode) res.status(error.statusCode).json({}); else next(error);
  });
  app.use((_req, res) => { res.json({ reached: true }); });
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const status = async (url: string, body?: unknown, method = body ? 'POST' : 'GET') => (await fetch(base + url, {
      method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    })).status;

    for (const [url, body] of [
      ['/projects/proj-outer/sessions'], ['/providers/sessions/sess-outer/messages'], ['/git/status?project=proj-outer'],
      ['/file-tree/media/content?path=%2Fwork%2Fouter%2Fa.mp4'],
      ['/file-tree/reveal', { path: '/work/outer/a.ts' }],
      ['/scheduled-messages', { sessionId: 'sess-outer', content: 'x' }],
    ] as const) assert.equal(await status(url, body), 423, url);
    for (const [url, body] of [
      ['/projects/proj-inner/sessions'], ['/providers/sessions/sess-other/messages'],
      // 사람이 쓴 글은 잠긴 경로로 시작해도 글일 뿐이다.
      ['/rooms', { content: '/work/outer/a.ts 봐줘' }],
    ] as const) assert.equal(await status(url, body), 200, url);

    const list = await (await fetch(`${base}/projects`)).json() as Array<{ lockKey?: string; sessions: unknown[]; displayName: string }>;
    assert.deepEqual(list.map((project) => [project.displayName, project.lockKey ?? null, project.sessions.length]), [
      ['proj-outer', 'project:proj-outer', 0], ['proj-inner', null, 1], ['proj-tree', 'project:proj-outer', 0], ['proj-other', null, 1],
    ]);
    const recent = await (await fetch(`${base}/providers/sessions/recent?exclude=/quiet`)).json() as { data: unknown };
    assert.deepEqual(recent.data, {
      exclude: ['/quiet', '/work/outer-worktrees/fix'], at: '1970-01-01T00:00:00.000Z', conversations: [{ sessionId: 'sess-other' }],
    });
    const search = await (await fetch(`${base}/providers/search/sessions`)).text();
    assert.equal(search, 'event: title-results\ndata: {"titleResults":[{"sessionId":"sess-other"}]}\n\n');

    const cookie = (await fetch(`${base}/auth/status`)).headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    const headers = { cookie: cookie.split(';')[0] };
    await fetch(`${base}/project-locks/unlock`, { method: 'POST', headers });
    assert.equal((await fetch(`${base}/projects/proj-outer/sessions`, { headers })).status, 200);
    assert.equal(await status('/projects/proj-outer/sessions'), 423);
    // 쿠키 값이 저장되면 데이터베이스를 본 사람이 그대로 쓸 수 있다.
    assert.ok(!raw()!.includes(headers.cookie.split('=')[1]));
    assert.ok(raw()!.includes(readDeviceId(headers.cookie)!));
  } finally {
    server.close();
  }
});

test('대화 하나만 잠그면 목록에 이름만 남고, 그 프로젝트는 지울 수 없다', async () => {
  const { service } = await locked('session:sess-other');
  const app = express();
  app.use('/api', createProjectLockGate(service).guardRequest);
  const project = { projectId: 'proj-other', sessions: [
    { id: 'sess-other', provider: 'claude', summary: '이름', lastUserMessage: '비밀' }, { id: 'sess-plain', summary: '열림' },
  ] };
  app.get('/api/projects', (_req, res) => { res.json([project]); });
  app.get('/api/projects/proj-other/sessions', (_req, res) => { res.json(project); });
  app.get('/api/rooms', (_req, res) => { res.json({ rooms: [{ roomId: 'r', hostSessionId: 'sess-other' }] }); });
  app.use((error: { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({});
  });
  app.use((_req, res) => { res.json({ reached: true }); });
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const read = async (url: string) => (await fetch(base + url)).json() as Promise<unknown>;
    const masked = [{ id: 'sess-other', provider: 'claude', summary: '이름', lockKey: 'session:sess-other' }, { id: 'sess-plain', summary: '열림' }];
    assert.deepEqual(await read('/projects'), [{ projectId: 'proj-other', sessions: masked }]);
    assert.deepEqual(await read('/projects/proj-other/sessions'), { projectId: 'proj-other', sessions: masked });
    assert.deepEqual(await read('/rooms'), { rooms: [] });
    assert.equal((await fetch(`${base}/providers/sessions/sess-other/messages`)).status, 423);
    assert.equal((await fetch(`${base}/git/status?project=proj-other`)).status, 200);
    assert.equal((await fetch(`${base}/projects/proj-other`, { method: 'DELETE' })).status, 423);
    assert.equal((await fetch(`${base}/projects/proj-inner`, { method: 'DELETE' })).status, 200);
  } finally {
    server.close();
  }
});

test('소켓에서도 잠긴 대화와 터미널만 막는다', async () => {
  const { service } = await locked('project:proj-outer');
  const gate = createProjectLockGate(service);
  const open = () => {
    const sent: string[] = [];
    const received: string[] = [];
    const socket = Object.assign(new EventEmitter(), { send: (data: unknown) => { sent.push(String(data)); }, close: () => undefined });
    gate.guardSocket(socket, undefined);
    socket.on('message', (data) => received.push(String(data)));
    return { socket, sent, received };
  };

  const chat = open();
  chat.socket.send(JSON.stringify({ kind: 'text', sessionId: 'sess-outer' }));
  chat.socket.send(JSON.stringify({ kind: 'text', sessionId: 'sess-other' }));
  assert.deepEqual(chat.sent, ['{"kind":"text","sessionId":"sess-other"}']);
  chat.socket.emit('message', Buffer.from(JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: 'sess-outer' }, { sessionId: 'sess-other' }] })));
  assert.deepEqual(chat.received, ['{"type":"chat.subscribe","sessions":[{"sessionId":"sess-other"}]}']);
  chat.socket.emit('message', Buffer.from(JSON.stringify({ type: 'chat.send', sessionId: 'sess-outer', content: 'x' })));
  assert.equal(chat.received.length, 1);
  assert.match(chat.sent.at(-1)!, /PROJECT_LOCKED/);

  // 터미널은 연 뒤에 잠가도 그 자리에서 멈춘다.
  const shell = open();
  shell.socket.emit('message', Buffer.from(JSON.stringify({ type: 'init', projectPath: '/work/other' })));
  shell.socket.emit('message', Buffer.from(JSON.stringify({ type: 'input', data: 'ls' })));
  assert.equal(shell.received.length, 2);
  await service.lock('owner', 'project:proj-other', 'lock-pass');
  shell.socket.emit('message', Buffer.from(JSON.stringify({ type: 'input', data: 'ls' })));
  shell.socket.send(JSON.stringify({ type: 'output', data: '비밀' }));
  assert.equal(shell.received.length, 2);
  assert.ok(!shell.sent.some((data) => data.includes('비밀')));
});
