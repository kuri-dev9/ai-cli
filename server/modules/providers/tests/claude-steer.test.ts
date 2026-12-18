import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { CLAUDE_PREDEFINED_MODELS } from '@/modules/providers/list/claude/claude-models.provider.js';
import {
  queryClaudeSDK,
  steerClaudeSDKSession,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import type { AnyRecord, NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

/**
 * 끼워 넣기는 실행 중인 턴의 stdin 에 우선순위 `next` 로 사용자 글을 쓴다. CLI 는 다음 도구
 * 호출 때 읽고 그 순간 메아리(`isReplay`)를 보낸다. 그 전에 턴이 끝나면 같은 프로세스의
 * 다음 턴에서 읽는다. 여기서는 `context.createQuery` 로 정해 둔 SDK 스트림을 흘려
 * `queryClaudeSDK` 를 몰고, 런타임이 CLI stdin 과 클라이언트에 쓴 것을 기록한다.
 */

const SESSION_ID = 'app-steer-session';
const NATIVE_ID = 'native-steer-session';
const STEER_ID = '0b5c3f8e-6d1a-4c2b-9e7f-1a2b3c4d5e6f';

type Scripted = {
  emit: (message: AnyRecord) => void;
  end: () => void;
  released: () => boolean;
  /** 런타임이 CLI stdin 에 쓴 글, 순서대로. */
  stdin: AnyRecord[];
  /** 런타임이 query 를 시작한 옵션. */
  options: () => AnyRecord | null;
};

type CreateQuery = NonNullable<ProviderRuntimeContext['createQuery']>;

function createScriptedQuery(): { createQuery: CreateQuery; script: Scripted } {
  const queue: Array<AnyRecord | null> = [];
  let wake: (() => void) | null = null;
  let released = false;
  let startedWith: AnyRecord | null = null;
  const stdin: AnyRecord[] = [];

  const script: Scripted = {
    emit: (message) => { queue.push(message); wake?.(); },
    end: () => { queue.push(null); wake?.(); },
    released: () => released,
    stdin,
    options: () => startedWith,
  };

  const createQuery: CreateQuery = ({ prompt, options }) => {
    startedWith = options;
    void (async () => {
      for await (const message of prompt) {
        stdin.push(message as AnyRecord);
      }
      released = true;
    })();

    const iterator = (async function* () {
      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = null;
          continue;
        }
        const next = queue.shift();
        if (next === null || next === undefined) {
          return;
        }
        yield next;
      }
    })();

    return Object.assign(iterator, { interrupt: async () => {} });
  };

  return { createQuery, script };
}

async function withRun(
  runTest: (context: { script: Scripted; sent: NormalizedMessage[] }) => Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'claude-steer-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(cwd, 'auth.db');
  await initializeDatabase();

  const { createQuery, script } = createScriptedQuery();
  const sent: NormalizedMessage[] = [];
  const writer = { send: (message: NormalizedMessage) => { sent.push(message); }, userId: null };
  const sessions = new ClaudeSessionsProvider();
  const context: ProviderRuntimeContext = {
    resolveProviderSessionId: () => null,
    resolveResumeModel: async () => undefined,
    getProviderModels: async () => CLAUDE_PREDEFINED_MODELS as never,
    normalizeMessage: (raw, sessionId) => sessions.normalizeMessage(raw, sessionId),
    isProviderInstalled: async () => true,
    createQuery,
  };

  try {
    const done = queryClaudeSDK('run four commands', { sessionId: SESSION_ID, cwd }, writer as never, context);
    await waitFor(() => script.stdin.length > 0);
    await runTest({ script, sent });
    script.end();
    await done;
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(cwd, { recursive: true, force: true });
  }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 25); });

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await settle();
  }
  assert.ok(condition(), 'condition never became true');
}

const init = () => ({ type: 'system', subtype: 'init', session_id: NATIVE_ID });
const toolUse = (id: string) => ({
  type: 'assistant', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'sleep 4' } }] },
});
const toolResult = (id: string) => ({
  type: 'user', session_id: NATIVE_ID, parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] },
});
/** CLI 가 stdin 에서 글을 읽을 때 보내는 메아리. */
const echo = (uuid: string, content: unknown) => ({
  type: 'user', session_id: NATIVE_ID, parent_tool_use_id: null, isReplay: true, uuid,
  message: { role: 'user', content },
});
const result = () => ({ type: 'result', subtype: 'success', session_id: NATIVE_ID, result: 'ok', duration_ms: 1, num_turns: 1 });

const userTexts = (sent: NormalizedMessage[]) => sent.filter((message) => message.kind === 'text' && message.role === 'user');
const completes = (sent: NormalizedMessage[]) => sent.filter((message) => message.kind === 'complete');

test('실행은 CLI 에 stdin 에서 읽은 글을 다시 흘리라고 한다', async () => {
  await withRun(async ({ script }) => {
    assert.deepEqual(script.options()?.extraArgs, { 'replay-user-messages': null });
    script.emit(init());
    script.emit(result());
  });
});

test('끼워 넣은 글은 돌고 있는 턴에 쓰이고, Claude 가 읽을 때 화면에 보인다', async () => {
  await withRun(async ({ script, sent }) => {
    script.emit(init());
    script.emit(toolUse('toolu_1'));
    script.emit(toolResult('toolu_1'));
    await settle();

    assert.equal(await steerClaudeSDKSession(SESSION_ID, 'skip the rest', { messageId: STEER_ID }), true);
    await waitFor(() => script.stdin.length === 2);
    const written = script.stdin[1];
    assert.equal(written.priority, 'next', '턴이 끝난 뒤가 아니라 다음 도구 호출 때 읽는다');
    assert.equal(written.uuid, STEER_ID);
    assert.deepEqual(written.message, { role: 'user', content: 'skip the rest' });
    assert.equal(userTexts(sent).length, 0, '읽기 전에는 아무것도 보이지 않는다');

    script.emit(toolUse('toolu_2'));
    script.emit(toolResult('toolu_2'));
    script.emit(echo(STEER_ID, 'skip the rest'));
    await settle();

    const shown = userTexts(sent);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].id, STEER_ID, '기록에 저장되는 id 를 그대로 단다');
    assert.equal(shown[0].content, 'skip the rest');
    assert.equal(shown[0].transcriptAnchorId, undefined, '턴 도중의 글은 고치기 기준점이 아니다');

    script.emit(result());
    await waitFor(() => completes(sent).length === 1);
    assert.equal(script.released(), true);
  });
});

test('턴의 원래 글의 메아리는 다시 보이지 않는다', async () => {
  await withRun(async ({ script, sent }) => {
    script.emit(init());
    script.emit(echo('9a9a9a9a-0000-4000-8000-000000000000', 'run four commands'));
    script.emit(result());
    await settle();

    assert.equal(userTexts(sent).length, 0);
  });
});

test('끼워 넣은 글을 읽기 전에 끝난 턴은 다음 턴을 기다린다', async () => {
  await withRun(async ({ script, sent }) => {
    script.emit(init());
    await settle();
    assert.equal(await steerClaudeSDKSession(SESSION_ID, 'one more thing', { messageId: STEER_ID }), true);

    // 그 뒤로 도구 호출이 없어 글을 읽지 않은 채 턴이 끝난다.
    script.emit(result());
    await settle();
    assert.equal(completes(sent).length, 0, '클라이언트에게는 아직 끝나지 않았다');
    assert.equal(script.released(), false, '다음 턴을 위해 stdin 을 열어 둔다');

    // CLI 가 같은 프로세스에서 그 글로 턴을 하나 더 돌린다.
    script.emit(init());
    script.emit(echo(STEER_ID, 'one more thing'));
    script.emit(result());
    await waitFor(() => completes(sent).length === 1);

    assert.equal(userTexts(sent).length, 1);
    assert.equal(script.released(), true);
  });
});

test('다음 턴이 끝내 오지 않으면 유예 시간 뒤 실행을 끝낸다', async () => {
  const previousGrace = process.env.CLAUDE_STEER_FOLLOW_UP_GRACE_MS;
  process.env.CLAUDE_STEER_FOLLOW_UP_GRACE_MS = '80';
  try {
    await withRun(async ({ script, sent }) => {
      script.emit(init());
      await settle();
      assert.equal(await steerClaudeSDKSession(SESSION_ID, 'dropped', { messageId: STEER_ID }), true);
      script.emit(result());
      await settle();
      assert.equal(completes(sent).length, 0);

      await waitFor(() => completes(sent).length === 1);
      assert.equal(script.released(), true);
    });
  } finally {
    if (previousGrace === undefined) {
      delete process.env.CLAUDE_STEER_FOLLOW_UP_GRACE_MS;
    } else {
      process.env.CLAUDE_STEER_FOLLOW_UP_GRACE_MS = previousGrace;
    }
  }
});

test('턴이 끝났다고 알린 뒤의 끼워 넣기는 거절한다', async () => {
  await withRun(async ({ script, sent }) => {
    script.emit(init());
    script.emit(result());
    await waitFor(() => completes(sent).length === 1);

    assert.equal(await steerClaudeSDKSession(SESSION_ID, 'too late', { messageId: STEER_ID }), false);
    assert.equal(script.stdin.length, 1, 'CLI 에 더 쓰지 않는다');
  });
});

test('살아 있는 실행이 없는 세션은 거절한다', async () => {
  assert.equal(await steerClaudeSDKSession('no-such-session', 'hello', { messageId: STEER_ID }), false);
});

test('기록은 턴 도중 읽은 글을 보낼 때의 id 로 사용자 글로 보인다', () => {
  const sessions = new ClaudeSessionsProvider();
  const row = {
    type: 'attachment',
    uuid: 'c139107b-b147-4d5f-a964-c9fee073c353',
    parentUuid: '4654fce4-daf3-4451-9658-443c3ae9411b',
    timestamp: '2026-11-07T11:41:08.552Z',
    attachment: { type: 'queued_command', prompt: 'skip the rest', source_uuid: STEER_ID, commandMode: 'prompt' },
  };

  const messages = sessions.normalizeMessage(row, SESSION_ID);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].kind, 'text');
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[0].content, 'skip the rest');
  assert.equal(messages[0].id, STEER_ID, '실시간 메아리와 같은 id 라 하나로 맞춰진다');
  assert.equal(messages[0].transcriptAnchorId, undefined);
});

test('기록은 CLI 가 스스로 넣은 대기 글을 보이지 않는다', () => {
  const sessions = new ClaudeSessionsProvider();
  const row = {
    type: 'attachment',
    uuid: 'd139107b-b147-4d5f-a964-c9fee073c353',
    timestamp: '2026-11-07T11:41:08.552Z',
    attachment: { type: 'queued_command', prompt: '<task-notification>done</task-notification>', commandMode: 'task-notification' },
  };

  assert.deepEqual(sessions.normalizeMessage(row, SESSION_ID), []);
});
