import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { closeConnection, initializeDatabase, roomsDb, scheduledMessagesDb, sessionsDb, userDb } from '@/modules/database/index.js';
import { issueAgentSignalToken } from '@/modules/providers/index.js';
import agentSignalsRoutes from '@/modules/scheduled-messages/agent-signals.routes.js';
import { buildSignalContent, resetSignalHopsForTest } from '@/modules/scheduled-messages/services/session-signals.service.js';

const SOURCE = '11111111-1111-4111-8111-aaaaaaaaaaaa';
const TARGET = '22222222-2222-4222-8222-bbbbbbbbbbbb';
const ROOM_HOST = '44444444-4444-4444-8444-dddddddddddd';
const ROOM_MEMBER = '55555555-5555-4555-8555-eeeeeeeeeeee';
const MCP_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'agent-signal-mcp.ts');

async function withSignalApi(runTest: (input: { url: string; userId: number }) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'agent-signals-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  resetSignalHopsForTest();

  const app = express();
  app.use(express.json());
  app.use('/api/agent-signals', agentSignalsRoutes);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const user = userDb.createUser('signaller', 'hash');
    sessionsDb.createAppSession(SOURCE, 'claude', '/work/alpha', '보내는 대화');
    sessionsDb.createAppSession(TARGET, 'codex', '/work/beta', '빌드봇');
    sessionsDb.createAppSession(ROOM_HOST, 'claude', '/work/alpha', '팀 룸');
    sessionsDb.createAppSession(ROOM_MEMBER, 'codex', '/work/alpha', '룸 참가자');
    roomsDb.createRoom(
      { roomId: 'room-1', hostSessionId: ROOM_HOST, projectPath: '/work/alpha', permissionMode: 'ask', maxAutoTurns: 6 },
      [{ participant_id: 'p-member', session_id: ROOM_MEMBER, provider: 'codex', model: null, claude_account_id: null, display_name: '참가자', role_name: '검토', role_prompt: '', persona: '', status: 'active', position: 0 }],
    );
    await runTest({ url: `http://127.0.0.1:${port}/api/agent-signals`, userId: Number(user.id) });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    resetSignalHopsForTest();
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** 신호 도구(MCP)를 띄워 JSON-RPC 로 부른다. */
function startMcp(url: string, sessionId: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', MCP_SCRIPT], {
    env: { ...process.env, AI_CLI_SIGNAL_URL: url, AI_CLI_SIGNAL_TOKEN: issueAgentSignalToken(sessionId) },
    stdio: ['pipe', 'pipe', 'pipe'],
  }) as ChildProcessWithoutNullStreams;
  let nextId = 1;
  let buffer = '';
  const waiting = new Map<number, (value: Record<string, unknown>) => void>();
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line) as Record<string, unknown>;
      waiting.get(Number(message.id))?.(message);
    }
  });
  const request = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await request('tools/call', { name, arguments: args });
    const result = response.result as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: result.isError === true, text: result.content[0].text };
  };
  return { request, callTool, stop: () => child.kill() };
}

test('신호 도구로 다른 폴더의 대화를 찾고, 일하는 도중에 바로 보낸다', async () => {
  await withSignalApi(async ({ url }) => {
    const mcp = startMcp(url, SOURCE);
    try {
      const init = await mcp.request('initialize');
      assert.equal((init.result as { serverInfo: { name: string } }).serverInfo.name, 'ai-cli-signal');
      const listed = await mcp.request('tools/list');
      assert.deepEqual((listed.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name), ['signal_whoami', 'signal_targets', 'signal_send', 'signal_inbox']);

      const me = JSON.parse((await mcp.callTool('signal_whoami')).text);
      assert.deepEqual(me, { address: '#aaaaaaaa', title: '보내는 대화', project: 'alpha', isRoom: false });

      const targets = JSON.parse((await mcp.callTool('signal_targets', { query: '빌드' })).text);
      assert.deepEqual(targets.map((target: { address: string }) => target.address), ['#bbbbbbbb']);
      // 룸 참가자는 목록에 없다. 룸은 있다.
      const all = JSON.parse((await mcp.callTool('signal_targets')).text);
      assert.ok(all.some((target: { title: string; isRoom: boolean }) => target.title === '팀 룸' && target.isRoom));
      assert.ok(!all.some((target: { title: string }) => target.title === '룸 참가자'));

      const sent = JSON.parse((await mcp.callTool('signal_send', { to: '#bbbbbbbb', message: '배포 끝났어. 화면 확인하고 결과 알려줘.' })).text);
      assert.equal(sent.ok, true);
      const [row] = scheduledMessagesDb.listPendingForSession(TARGET);
      assert.match(row.content, /^\[신호\] 다른 대화 "보내는 대화"\(프로젝트 alpha, #aaaaaaaa\)/);
      assert.match(row.content, /배포 끝났어\. 화면 확인하고 결과 알려줘\.$/);

      // 못 찾으면 후보와 함께 알려 준다.
      const missed = JSON.parse((await mcp.callTool('signal_send', { to: 'beta-빌드-87', message: '안녕' })).text);
      assert.equal(missed.ok, false);
      assert.ok(missed.candidates.some((candidate: { address: string }) => candidate.address === '#bbbbbbbb'));
    } finally {
      mcp.stop();
    }
  });
});

test('받은함은 아직 들어가지 않은 신호를 가져가고, 가져간 것은 다시 들어가지 않는다. 기다릴 수도 있다', async () => {
  await withSignalApi(async ({ url, userId }) => {
    const mcp = startMcp(url, SOURCE);
    try {
      assert.deepEqual(JSON.parse((await mcp.callTool('signal_inbox')).text).messages, []);

      // 기다리는 사이에 답이 온다.
      const waiting = mcp.callTool('signal_inbox', { wait_seconds: 5 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const reply = scheduledMessagesDb.create({
        userId,
        sessionId: SOURCE,
        content: buildSignalContent(TARGET, '확인했어. 화면 둘 다 열려.', false),
        options: { signal: { fromSessionId: TARGET, hop: 2 } },
        scheduledFor: new Date(Date.now() + 30_000),
      });
      const inbox = JSON.parse((await waiting).text);
      assert.equal(inbox.messages.length, 1);
      assert.equal(inbox.messages[0].from, '#bbbbbbbb');
      assert.match(inbox.messages[0].message, /확인했어\. 화면 둘 다 열려\.$/);
      // 가져간 신호는 나중에 새 차례로 또 들어가지 않는다.
      assert.equal(scheduledMessagesDb.listPendingForSession(SOURCE).some((row) => row.id === reply.id), false);
    } finally {
      mcp.stop();
    }
  });
});

test('룸 참가자의 신호 도구는 룸 주소로 주고받고, 잘못된 토큰은 막는다', async () => {
  await withSignalApi(async ({ url }) => {
    const mcp = startMcp(url, ROOM_MEMBER);
    try {
      const me = JSON.parse((await mcp.callTool('signal_whoami')).text);
      assert.equal(me.address, '#dddddddd');
      assert.equal(me.isRoom, true);
      await mcp.callTool('signal_send', { to: '빌드봇', message: '룸에서 부탁합니다' });
      const [row] = scheduledMessagesDb.listPendingForSession(TARGET);
      assert.equal(JSON.parse(row.options).signal.fromSessionId, ROOM_HOST);
      assert.match(row.content, /^\[신호\] 룸 "팀 룸"/);
    } finally {
      mcp.stop();
    }

    const response = await fetch(`${url}/whoami`, { method: 'POST', headers: { Authorization: `Bearer ${SOURCE}.forged` } });
    assert.equal(response.status, 401);
  });
});
