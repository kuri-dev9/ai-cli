import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';

import { createProjectLockGate, ensureDeviceId, readDeviceId, readGroupAssignments } from '../project-lock-gate.service.js';
import { createProjectLocksService } from '../project-locks.service.js';

const PROJECTS = [
  { project_id: 'proj-outer', project_path: '/work/outer' },
  { project_id: 'proj-inner', project_path: '/work/outer/inner' },
  { project_id: 'proj-tree', project_path: '/work/outer-worktrees/fix' },
  { project_id: 'proj-other', project_path: '/work/other' },
];
const SESSIONS: Record<string, string> = { 'sess-outer': '/work/outer', 'sess-other': '/work/other' };

function setup(assignments: Record<string, string> = {}) {
  let raw: string | null = null;
  const clock = { now: 0 };
  const service = createProjectLocksService({
    readState: () => raw,
    writeState: (value) => { raw = value; },
    listProjects: () => PROJECTS,
    readGroupAssignments: () => assignments,
    findConversationPath: (id) => SESSIONS[id] ?? null,
    hashPassword: async (password) => `hash:${password}`,
    comparePassword: async (password, hash) => hash === `hash:${password}`,
    isAccountPassword: async (password) => password === 'login-password',
    announceChange: () => undefined,
    now: () => clock.now,
  });
  return { service, clock, raw: () => raw };
}

async function locked(...keys: string[]) {
  const context = setup({ 'proj-other': 'g-1' });
  await context.service.setPassword(undefined, 'lock-pass');
  keys.forEach((key) => context.service.lock(key));
  return context;
}

test('로그인 비밀번호나 짧은 비밀번호로는 정할 수 없고, 정하기 전에는 잠글 수 없다', async () => {
  const { service } = setup();
  assert.throws(() => service.lock('project:proj-outer'), { code: 'LOCK_PASSWORD_REQUIRED' });
  await assert.rejects(service.setPassword(undefined, 'login-password'), { code: 'LOCK_PASSWORD_SAME_AS_ACCOUNT' });
  await assert.rejects(service.setPassword(undefined, '123'), { code: 'LOCK_PASSWORD_TOO_SHORT' });
  await service.setPassword(undefined, 'lock-pass');
  await assert.rejects(service.setPassword('틀림', 'next-pass'), { code: 'LOCK_PASSWORD_WRONG' });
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
  assert.throws(() => service.removeLock('mac', 'project:proj-outer'), { code: 'PROJECT_LOCKED' });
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

test('비밀번호를 바꾸면 풀어 둔 브라우저도 다시 잠긴다', async () => {
  const { service } = await locked('project:proj-outer');
  await service.unlock('mac', 'project:proj-outer', 'lock-pass');
  await service.setPassword('lock-pass', 'next-pass');
  assert.ok(service.getView('mac'));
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
  service.lock('project:proj-other');
  shell.socket.emit('message', Buffer.from(JSON.stringify({ type: 'input', data: 'ls' })));
  shell.socket.send(JSON.stringify({ type: 'output', data: '비밀' }));
  assert.equal(shell.received.length, 2);
  assert.ok(!shell.sent.some((data) => data.includes('비밀')));
});
