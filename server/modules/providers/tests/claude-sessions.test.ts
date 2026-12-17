import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'claude-provider-db-'));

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

const SESSION_ID = 'claude-session-1';
const AGENT_ID = 'a1b2c3d4e5f60718';
const AGENT_TOOL_USE_ID = 'toolu_agent_1';

/**
 * Writes the transcript pair current Claude versions produce for one async
 * subagent: the parent session, and the agent's own transcript plus sidecar
 * metadata under `<session>/subagents/`.
 */
async function writeClaudeSubagentSession(projectDirectory: string): Promise<string> {
  const parentPath = path.join(projectDirectory, `${SESSION_ID}.jsonl`);
  const subagentDirectory = path.join(projectDirectory, SESSION_ID, 'subagents');
  await mkdir(subagentDirectory, { recursive: true });

  const parentLines = [
    {
      type: 'assistant',
      uuid: 'assistant-1',
      sessionId: SESSION_ID,
      timestamp: '2026-08-21T10:00:00.000Z',
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: AGENT_TOOL_USE_ID,
          name: 'Agent',
          input: { subagent_type: 'Explore', description: 'Survey the repo', prompt: 'Look around' },
        }],
      },
    },
    {
      type: 'user',
      uuid: 'launch-ack-1',
      sessionId: SESSION_ID,
      timestamp: '2026-08-21T10:00:01.000Z',
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: AGENT_TOOL_USE_ID,
          content: 'Async agent launched successfully. agentId: internal bookkeeping',
        }],
      },
      toolUseResult: {
        // The CLI's generated tool-output schema (`AgentOutput` in the SDK's
        // sdk-tools.d.ts) names this `status: 'async_launched'` — there is no
        // `isAsync` boolean on the real object.
        status: 'async_launched',
        agentId: AGENT_ID,
        description: 'Survey the repo',
        resolvedModel: 'claude-opus-5',
      },
    },
    {
      type: 'user',
      uuid: 'notification-1',
      sessionId: SESSION_ID,
      timestamp: '2026-08-21T10:05:00.000Z',
      message: {
        role: 'user',
        content: [{
          type: 'text',
          text: [
            '<task-notification>',
            `<task-id>${AGENT_ID}</task-id>`,
            `<tool-use-id>${AGENT_TOOL_USE_ID}</tool-use-id>`,
            '<status>completed</status>',
            '<summary>Agent "Survey the repo" finished</summary>',
            '<result>The repo has two packages.</result>',
            '</task-notification>',
          ].join('\n'),
        }],
      },
    },
  ];
  await writeFile(parentPath, `${parentLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

  const agentLines = [
    {
      type: 'assistant',
      isSidechain: true,
      agentId: AGENT_ID,
      timestamp: '2026-08-21T10:00:30.000Z',
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [
          { type: 'text', text: 'Starting the survey.' },
          { type: 'tool_use', id: 'toolu_child_1', name: 'Read', input: { file_path: '/repo/package.json' } },
        ],
      },
    },
    {
      type: 'user',
      isSidechain: true,
      agentId: AGENT_ID,
      timestamp: '2026-08-21T10:00:31.000Z',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_child_1', content: '{"name":"repo"}' }],
      },
    },
  ];
  await writeFile(
    path.join(subagentDirectory, `agent-${AGENT_ID}.jsonl`),
    `${agentLines.map((line) => JSON.stringify(line)).join('\n')}\n`,
    'utf8',
  );
  await writeFile(
    path.join(subagentDirectory, `agent-${AGENT_ID}.meta.json`),
    JSON.stringify({ agentType: 'Explore', description: 'Survey the repo', toolUseId: AGENT_TOOL_USE_ID, spawnDepth: 1 }),
    'utf8',
  );

  return parentPath;
}

test('Claude history attaches a subagent transcript stored under the session directory', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-subagent-'));

  try {
    const parentPath = await writeClaudeSubagentSession(tempRoot);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Subagent session', now, now, parentPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(SESSION_ID, {
        providerSessionId: SESSION_ID,
      });
      const agentRow = history.messages.find(
        (message) => message.kind === 'tool_use' && message.toolId === AGENT_TOOL_USE_ID,
      );

      assert.ok(agentRow, 'the Agent call must be in the transcript');
      assert.equal(agentRow.subagent?.id, AGENT_ID);
      assert.equal(agentRow.subagent?.type, 'Explore');
      assert.equal(agentRow.subagent?.description, 'Survey the repo');
      assert.equal(agentRow.subagent?.status, 'completed');

      // The agent's own work — prose and tool calls — comes from its separate
      // transcript, which is the file the previous lookup never found.
      assert.equal(agentRow.subagentTools?.length, 2);
      assert.equal(agentRow.subagentTools?.[0].kind, 'text');
      assert.equal(agentRow.subagentTools?.[1].toolName, 'Read');
      assert.equal(agentRow.subagentTools?.[1].toolResult?.content, '{"name":"repo"}');
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Claude history folds an agent task notification into the call that spawned it', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-notification-'));

  try {
    const parentPath = await writeClaudeSubagentSession(tempRoot);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Subagent session', now, now, parentPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(SESSION_ID, {
        providerSessionId: SESSION_ID,
      });
      const agentRow = history.messages.find(
        (message) => message.kind === 'tool_use' && message.toolId === AGENT_TOOL_USE_ID,
      );

      // The launch acknowledgement is internal bookkeeping; the agent's answer
      // is what belongs on its card.
      assert.equal(agentRow?.toolResult?.content, 'The repo has two packages.');

      const strayNotification = history.messages.find(
        (message) => typeof message.content === 'string' && message.content.includes('<task-notification>'),
      );
      assert.equal(strayNotification, undefined, 'the folded notification must not also render on its own');
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

/** Strips the `<task-notification>` turn so the agent has no reported outcome. */
async function dropTaskNotification(parentPath: string): Promise<void> {
  const raw = await readFile(parentPath, 'utf8');
  await writeFile(
    parentPath,
    `${raw.split('\n').filter((line) => line && !line.includes('task-notification')).join('\n')}\n`,
    'utf8',
  );
}

/**
 * Writes an async launch with no `<task-notification>` at all, whose agent
 * transcript ends on an unresolved tool call — the live-run shape, as opposed
 * to `dropTaskNotification`'s "notification missing but the agent's own
 * transcript already resolved" shape.
 */
async function writeStillRunningAgentSession(projectDirectory: string): Promise<string> {
  const parentPath = path.join(projectDirectory, `${SESSION_ID}.jsonl`);
  const subagentDirectory = path.join(projectDirectory, SESSION_ID, 'subagents');
  await mkdir(subagentDirectory, { recursive: true });

  const parentLines = [
    {
      type: 'assistant',
      uuid: 'assistant-1',
      sessionId: SESSION_ID,
      timestamp: '2026-08-21T10:00:00.000Z',
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: AGENT_TOOL_USE_ID,
          name: 'Agent',
          input: { subagent_type: 'Explore', description: 'Survey the repo', prompt: 'Look around' },
        }],
      },
    },
    {
      type: 'user',
      uuid: 'launch-ack-1',
      sessionId: SESSION_ID,
      timestamp: '2026-08-21T10:00:01.000Z',
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: AGENT_TOOL_USE_ID,
          content: 'Async agent launched successfully.',
        }],
      },
      toolUseResult: {
        status: 'async_launched',
        agentId: AGENT_ID,
        description: 'Survey the repo',
      },
    },
  ];
  await writeFile(parentPath, `${parentLines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

  const agentLines = [
    {
      type: 'assistant',
      isSidechain: true,
      agentId: AGENT_ID,
      timestamp: '2026-08-21T10:00:30.000Z',
      message: {
        role: 'assistant',
        model: 'claude-opus-5',
        content: [
          { type: 'text', text: 'Starting the survey.' },
          { type: 'tool_use', id: 'toolu_child_1', name: 'Read', input: { file_path: '/repo/package.json' } },
        ],
      },
    },
    // No matching tool_result row: the agent is still working the call.
  ];
  await writeFile(
    path.join(subagentDirectory, `agent-${AGENT_ID}.jsonl`),
    `${agentLines.map((line) => JSON.stringify(line)).join('\n')}\n`,
    'utf8',
  );
  await writeFile(
    path.join(subagentDirectory, `agent-${AGENT_ID}.meta.json`),
    JSON.stringify({ agentType: 'Explore', description: 'Survey the repo', toolUseId: AGENT_TOOL_USE_ID, spawnDepth: 1 }),
    'utf8',
  );

  return parentPath;
}

test('Claude history reports an async agent as still running before any notification or resolved tool call arrives', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-running-agent-'));

  try {
    const parentPath = await writeStillRunningAgentSession(tempRoot);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Subagent session', now, now, parentPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(SESSION_ID, {
        providerSessionId: SESSION_ID,
      });
      const agentRow = history.messages.find(
        (message) => message.kind === 'tool_use' && message.toolId === AGENT_TOOL_USE_ID,
      );

      assert.equal(agentRow?.subagent?.status, 'running');
      assert.equal(agentRow?.toolResult?.content, '', 'the launch acknowledgement must never show as a result');
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Claude history reads a missing notification off the agent\'s own transcript', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-finished-agent-'));

  try {
    const parentPath = await writeClaudeSubagentSession(tempRoot);
    await dropTaskNotification(parentPath);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Subagent session', now, now, parentPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(SESSION_ID, {
        providerSessionId: SESSION_ID,
      });
      const agentRow = history.messages.find(
        (message) => message.kind === 'tool_use' && message.toolId === AGENT_TOOL_USE_ID,
      );

      // The notification can be compacted out of a long session. The agent's
      // transcript ends on a resolved tool call, so it finished — reporting it
      // as still running would leave a spinner on the card forever.
      assert.equal(agentRow?.subagent?.status, 'completed');
      assert.equal(agentRow?.toolResult?.content, '', 'the launch acknowledgement must never show as a result');
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Claude history keeps an agent running when its transcript stops mid tool call', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-running-agent-'));

  try {
    const parentPath = await writeClaudeSubagentSession(tempRoot);
    await dropTaskNotification(parentPath);

    // Drop the child tool result: the agent is mid-call, which is the only
    // in-file evidence that it is still working.
    const agentPath = path.join(tempRoot, SESSION_ID, 'subagents', `agent-${AGENT_ID}.jsonl`);
    const agentRaw = await readFile(agentPath, 'utf8');
    await writeFile(
      agentPath,
      `${agentRaw.split('\n').filter((line) => line && !line.includes('tool_result')).join('\n')}\n`,
      'utf8',
    );

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Subagent session', now, now, parentPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(SESSION_ID, {
        providerSessionId: SESSION_ID,
      });
      const agentRow = history.messages.find(
        (message) => message.kind === 'tool_use' && message.toolId === AGENT_TOOL_USE_ID,
      );

      assert.equal(agentRow?.subagent?.status, 'running');
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Claude history trims a subagent timeline down to a preview', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-big-agent-'));

  try {
    const parentPath = await writeClaudeSubagentSession(tempRoot);

    // One child command with a very large output, which is what makes an
    // agent-heavy session's history payload balloon.
    const hugeOutput = 'x'.repeat(50_000);
    const agentPath = path.join(tempRoot, SESSION_ID, 'subagents', `agent-${AGENT_ID}.jsonl`);
    const agentRaw = await readFile(agentPath, 'utf8');
    const enlarged = agentRaw
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const entry = JSON.parse(line) as { message?: { content?: Array<{ type?: string; content?: string }> } };
        for (const part of entry.message?.content ?? []) {
          if (part.type === 'tool_result') {
            part.content = hugeOutput;
          }
        }
        return JSON.stringify(entry);
      })
      .join('\n');
    await writeFile(agentPath, `${enlarged}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Subagent session', now, now, parentPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(SESSION_ID, {
        providerSessionId: SESSION_ID,
      });
      const agentRow = history.messages.find(
        (message) => message.kind === 'tool_use' && message.toolId === AGENT_TOOL_USE_ID,
      );
      const childResult = String(agentRow?.subagentTools?.[1].toolResult?.content ?? '');

      assert.ok(childResult.length < 6000, `nested output must be trimmed, got ${childResult.length}`);
      assert.match(childResult, /more characters$/, 'the trim must say how much was omitted');
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

const EDIT_SESSION_ID = 'claude-edit-session';

/**
 * Writes a transcript where one prompt was edited: the replacement shares a
 * parent with the original, which is the shape Claude's resume-partway leaves
 * behind. Nothing is deleted from the file.
 */
async function writeEditedTranscript(projectDirectory: string): Promise<string> {
  const transcriptPath = path.join(projectDirectory, `${EDIT_SESSION_ID}.jsonl`);
  const rows = [
    {
      type: 'user', uuid: 'u1', parentUuid: null, sessionId: EDIT_SESSION_ID,
      timestamp: '2026-08-23T10:00:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'first prompt' }] },
    },
    {
      type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: EDIT_SESSION_ID,
      timestamp: '2026-08-23T10:00:01.000Z',
      message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'first answer' }] },
    },
    {
      type: 'user', uuid: 'u2', parentUuid: 'a1', sessionId: EDIT_SESSION_ID,
      timestamp: '2026-08-23T10:00:02.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'original second prompt' }] },
    },
    {
      type: 'assistant', uuid: 'a2', parentUuid: 'u2', sessionId: EDIT_SESSION_ID,
      timestamp: '2026-08-23T10:00:03.000Z',
      message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'answer to be replaced' }] },
    },
    // The edit: same parent as u2, written later.
    {
      type: 'user', uuid: 'u2b', parentUuid: 'a1', sessionId: EDIT_SESSION_ID,
      timestamp: '2026-08-23T10:00:04.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'edited second prompt' }] },
    },
    {
      type: 'assistant', uuid: 'a2b', parentUuid: 'u2b', sessionId: EDIT_SESSION_ID,
      timestamp: '2026-08-23T10:00:05.000Z',
      message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'answer to the edit' }] },
    },
  ];

  await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  return transcriptPath;
}

test('an edited prompt replaces the one it superseded instead of stacking on it', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-edit-history-'));

  try {
    const transcriptPath = await writeEditedTranscript(tempRoot);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(EDIT_SESSION_ID, 'claude', tempRoot, 'Edited session', now, now, transcriptPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(EDIT_SESSION_ID, {
        providerSessionId: EDIT_SESSION_ID,
      });
      const texts = history.messages.map((message) => message.content);

      assert.deepEqual(texts, [
        'first prompt',
        'first answer',
        'edited second prompt',
        'answer to the edit',
      ]);
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('a queued task notification written twice does not hide the conversation that followed it', { concurrency: false }, async () => {
  // Claude 는 대기열에 넣은 알림을 먼저 한 줄 쓰고 대화를 그 아래로 이어 간 뒤, 차례가
  // 오면 같은 부모 아래에 같은 알림을 한 줄 더 쓴다. 나중 줄이 이긴다고 보면 그 사이의
  // 사용자 질문과 답이 모두 숨는다.
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-queued-notification-'));
  const sessionId = 'claude-queued-notification';
  const notification = '<task-notification> <task-id>b1</task-id> </task-notification>';
  const row = (uuid: string, parentUuid: string | null, type: string, text: string, extra: Record<string, unknown> = {}) => ({
    type, uuid, parentUuid, sessionId, timestamp: '2026-12-14T02:49:26.000Z', ...extra,
    message: type === 'user'
      ? { role: 'user', content: text }
      : { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text }] },
  });

  try {
    const transcriptPath = path.join(tempRoot, `${sessionId}.jsonl`);
    const rows = [
      row('u1', null, 'user', 'start the experiment'),
      row('a1', 'u1', 'assistant', 'started'),
      row('n1', 'a1', 'user', notification, { promptSource: 'system', rowSource: 'harness', queueTranscriptOnly: true }),
      row('u2', 'n1', 'user', 'is it done yet?'),
      row('a2', 'u2', 'assistant', 'yes, here are the results'),
      // 차례가 와서 다시 쓴 같은 알림. 부모는 처음 줄과 같다. 표시(promptSource)가 없는
      // 기록도 있어, 내용만으로 알림을 알아보는지도 함께 본다.
      row('n2', 'a1', 'user', notification, { rowSource: 'recorded' }),
      row('a3', 'n2', 'assistant', 'noted'),
      row('u3', 'a2', 'user', 'great, commit it'),
      row('a4', 'u3', 'assistant', 'committed'),
    ];
    await writeFile(transcriptPath, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(sessionId, 'claude', tempRoot, 'Queued notification', now, now, transcriptPath);
      const history = await new ClaudeSessionsProvider().fetchHistory(sessionId, { providerSessionId: sessionId });
      const texts = history.messages.map((message) => message.content);
      assert.ok(texts.includes('is it done yet?'), JSON.stringify(texts));
      assert.ok(texts.includes('great, commit it'), JSON.stringify(texts));
      assert.equal(texts.at(-1), 'committed');
      // 다시 쓴 알림 아래의 답도 실제로 한 일이라 숨기지 않는다.
      assert.ok(texts.includes('noted'), JSON.stringify(texts));
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('an edit is still resolved by the branch the transcript continues on', { concurrency: false }, async () => {
  // 고친 질문을 뒤에 붙였는데 대화가 옛 갈래에서 이어지는 일은 없지만, 갈래를 마지막
  // 줄로 고르므로 순서가 아니라 이어진 쪽이 남는다.
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-live-branch-'));
  const sessionId = 'claude-live-branch';
  const row = (uuid: string, parentUuid: string | null, type: string, text: string) => ({
    type, uuid, parentUuid, sessionId, timestamp: '2026-12-14T02:00:00.000Z',
    message: type === 'user'
      ? { role: 'user', content: [{ type: 'text', text }] }
      : { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text }] },
  });
  try {
    const transcriptPath = path.join(tempRoot, `${sessionId}.jsonl`);
    const rows = [
      row('u1', null, 'user', 'first'),
      row('a1', 'u1', 'assistant', 'first answer'),
      row('u2', 'a1', 'user', 'kept prompt'),
      row('u2x', 'a1', 'user', 'dead-end prompt'),
      row('a2', 'u2', 'assistant', 'kept answer'),
    ];
    await writeFile(transcriptPath, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(sessionId, 'claude', tempRoot, 'Live branch', now, now, transcriptPath);
      const history = await new ClaudeSessionsProvider().fetchHistory(sessionId, { providerSessionId: sessionId });
      assert.deepEqual(history.messages.map((message) => message.content), ['first', 'first answer', 'kept prompt', 'kept answer']);
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('parallel tool calls are not mistaken for an edit', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-parallel-tools-'));
  const sessionId = 'claude-parallel-session';

  try {
    const transcriptPath = path.join(tempRoot, `${sessionId}.jsonl`);
    // One assistant turn issuing two tools: each tool_result parents onto the
    // same row, so this row has two children — a branch point that must not be
    // pruned, or tool output disappears from every transcript in the app.
    const rows = [
      {
        type: 'user', uuid: 'p1', parentUuid: null, sessionId,
        timestamp: '2026-08-23T10:00:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'do two things' }] },
      },
      {
        type: 'assistant', uuid: 'pa1', parentUuid: 'p1', sessionId,
        timestamp: '2026-08-23T10:00:01.000Z',
        message: {
          role: 'assistant', model: 'claude-opus-5',
          content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/a' } }],
        },
      },
      {
        type: 'user', uuid: 'pr1', parentUuid: 'pa1', sessionId,
        timestamp: '2026-08-23T10:00:02.000Z',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'contents of a' }] },
      },
      {
        type: 'user', uuid: 'pr2', parentUuid: 'pa1', sessionId,
        timestamp: '2026-08-23T10:00:03.000Z',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-2', content: 'contents of b' }] },
      },
    ];
    await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(sessionId, 'claude', tempRoot, 'Parallel tools', now, now, transcriptPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(sessionId, {
        providerSessionId: sessionId,
      });

      assert.equal(
        history.messages.some((message) => message.content === 'do two things'),
        true,
      );
      const toolRow = history.messages.find((message) => message.kind === 'tool_use');
      assert.ok(toolRow, 'the tool call survives');
      assert.equal(toolRow?.toolResult?.content, 'contents of a');
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('resolving an edit anchor returns the assistant turn before it', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-edit-anchor-'));

  try {
    const transcriptPath = await writeEditedTranscript(tempRoot);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(EDIT_SESSION_ID, 'claude', tempRoot, 'Edited session', now, now, transcriptPath);
      const provider = new ClaudeSessionsProvider();

      // Resuming is inclusive of the row it names, so replacing `u2b` must
      // resume through `a1` — naming `u2b` itself would leave the prompt being
      // replaced in context.
      assert.deepEqual(
        await provider.resolveEditAnchor(EDIT_SESSION_ID, 'u2b'),
        { found: true, resumeThroughId: 'a1' },
      );

      // Nothing precedes the first prompt, so the conversation starts over.
      assert.deepEqual(
        await provider.resolveEditAnchor(EDIT_SESSION_ID, 'u1'),
        { found: true, resumeThroughId: null },
      );

      assert.deepEqual(
        await provider.resolveEditAnchor(EDIT_SESSION_ID, 'not-in-transcript'),
        { found: false, resumeThroughId: null },
      );
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('user turns carry the transcript uuid so they can be edited', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-anchor-ids-'));

  try {
    const transcriptPath = await writeEditedTranscript(tempRoot);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(EDIT_SESSION_ID, 'claude', tempRoot, 'Edited session', now, now, transcriptPath);

      const history = await new ClaudeSessionsProvider().fetchHistory(EDIT_SESSION_ID, {
        providerSessionId: EDIT_SESSION_ID,
      });

      const userRows = history.messages.filter((message) => message.role === 'user');
      assert.deepEqual(
        userRows.map((message) => message.transcriptAnchorId),
        ['u1', 'u2b'],
      );
      // Assistant rows are never an anchor: the UI only offers editing on a
      // turn the user typed.
      assert.equal(
        history.messages.some((message) => message.role !== 'user' && message.transcriptAnchorId),
        false,
      );
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('resolving an edit anchor skips rows that are not conversation turns', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-anchor-skip-'));
  const sessionId = 'claude-anchor-skip-session';

  try {
    const transcriptPath = path.join(tempRoot, `${sessionId}.jsonl`);
    // An attachment row sits between the assistant turn and the next prompt.
    // Resuming names an assistant message, so the walk has to pass over it —
    // naming the attachment would resume at something the SDK cannot address.
    const rows = [
      {
        type: 'user', uuid: 'su1', parentUuid: null, sessionId,
        timestamp: '2026-08-23T10:00:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      },
      {
        type: 'assistant', uuid: 'sa1', parentUuid: 'su1', sessionId,
        timestamp: '2026-08-23T10:00:01.000Z',
        message: { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'hi' }] },
      },
      {
        type: 'attachment', uuid: 'sat1', parentUuid: 'sa1', sessionId,
        timestamp: '2026-08-23T10:00:02.000Z',
      },
      {
        type: 'user', uuid: 'su2', parentUuid: 'sat1', sessionId,
        timestamp: '2026-08-23T10:00:03.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'second prompt' }] },
      },
    ];
    await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(sessionId, 'claude', tempRoot, 'Anchor skip', now, now, transcriptPath);

      assert.deepEqual(
        await new ClaudeSessionsProvider().resolveEditAnchor(sessionId, 'su2'),
        { found: true, resumeThroughId: 'sa1' },
      );
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

/**
 * Token-level streaming. The SDK only emits these once `includePartialMessages`
 * is set, and it wraps every raw Anthropic event as `stream_event`. The bare
 * (unwrapped) shape is kept working for callers that pass an event directly.
 */
test('a wrapped text delta becomes a stream_delta', () => {
  const normalized = new ClaudeSessionsProvider().normalizeMessage({
    type: 'stream_event',
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
  }, SESSION_ID);

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].kind, 'stream_delta');
  assert.equal(normalized[0].content, 'Hel');
});

test('an unwrapped text delta still becomes a stream_delta', () => {
  const normalized = new ClaudeSessionsProvider().normalizeMessage({
    type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' },
  }, SESSION_ID);

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].kind, 'stream_delta');
  assert.equal(normalized[0].content, 'lo');
});

test('a block stop closes the stream', () => {
  const normalized = new ClaudeSessionsProvider().normalizeMessage({
    type: 'stream_event',
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    event: { type: 'content_block_stop', index: 0 },
  }, SESSION_ID);

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].kind, 'stream_end');
});

test('thinking and tool-input deltas never reach the transcript as text', () => {
  const provider = new ClaudeSessionsProvider();

  for (const delta of [
    { type: 'thinking_delta', thinking: 'weighing options' },
    { type: 'input_json_delta', partial_json: '{"file_pa' },
    { type: 'signature_delta', signature: 'abc' },
  ]) {
    assert.deepEqual(provider.normalizeMessage({
      type: 'stream_event',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      event: { type: 'content_block_delta', index: 0, delta },
    }, SESSION_ID), [], `${delta.type} leaked into the transcript`);
  }
});

test('a subagent delta stays out of the main thread', () => {
  const provider = new ClaudeSessionsProvider();

  assert.deepEqual(provider.normalizeMessage({
    type: 'stream_event',
    session_id: SESSION_ID,
    parent_tool_use_id: AGENT_TOOL_USE_ID,
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'subagent says' } },
  }, SESSION_ID), []);

  assert.deepEqual(provider.normalizeMessage({
    type: 'stream_event',
    session_id: SESSION_ID,
    parent_tool_use_id: AGENT_TOOL_USE_ID,
    event: { type: 'content_block_stop', index: 0 },
  }, SESSION_ID), []);
});

test('partial events with no transcript shape are dropped, not read as empty turns', () => {
  const provider = new ClaudeSessionsProvider();

  for (const event of [
    { type: 'message_start', message: { role: 'assistant', content: [] } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'ping' },
  ]) {
    assert.deepEqual(provider.normalizeMessage({
      type: 'stream_event', session_id: SESSION_ID, parent_tool_use_id: null, event,
    }, SESSION_ID), [], `${event.type} produced a message`);
  }
});

// CLI 2.1.3xx 부터 transcript 에 API 요청 본문(`api-request-blob`)이 섞인다.
// 앞 턴의 글과 도구 호출을 `message` 째로 담지만 `uuid`·`timestamp` 가 없어서,
// 대화로 읽으면 읽을 때마다 "지금" 시각의 복제본이 되어 대화 맨 아래에 붙었다.
test('Claude history ignores api-request-blob rows that replay earlier turns', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-request-blob-'));

  try {
    const transcriptPath = path.join(tempRoot, `${SESSION_ID}.jsonl`);
    const lines = [
      { type: 'queue-operation', sessionId: SESSION_ID, timestamp: '2026-10-29T01:09:00.000Z' },
      {
        type: 'user',
        uuid: 'user-1',
        parentUuid: null,
        sessionId: SESSION_ID,
        timestamp: '2026-10-29T01:09:01.000Z',
        message: { role: 'user', content: '계정 여러 개 가능할까?' },
      },
      {
        type: 'api-request-blob',
        sessionId: SESSION_ID,
        hash: 'blob-user',
        message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>지시</system-reminder>' }] },
      },
      {
        type: 'assistant',
        uuid: 'assistant-1',
        parentUuid: 'user-1',
        sessionId: SESSION_ID,
        timestamp: '2026-10-29T01:09:06.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: '구조부터 볼게요.' }] },
      },
      {
        type: 'assistant',
        uuid: 'assistant-2',
        parentUuid: 'assistant-1',
        sessionId: SESSION_ID,
        timestamp: '2026-10-29T01:09:07.000Z',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }] },
      },
      {
        type: 'api-request-blob',
        sessionId: SESSION_ID,
        hash: 'blob-assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: '구조부터 볼게요.' },
            { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } },
          ],
        },
      },
      { type: 'api-request', sessionId: SESSION_ID, id: 'req-1', timestamp: '2026-10-29T01:09:08.000Z' },
    ];
    await writeFile(transcriptPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Blob session', now, now, transcriptPath);

      for (const limit of [null, 20]) {
        const history = await new ClaudeSessionsProvider().fetchHistory(SESSION_ID, {
          providerSessionId: SESSION_ID,
          limit,
        });

        assert.deepEqual(
          history.messages.map((message) => [message.kind, message.role ?? null, message.id]),
          [
            ['text', 'user', 'user-1'],
            ['text', 'assistant', 'assistant-1_0'],
            ['tool_use', null, 'assistant-2_0'],
          ],
          `limit=${limit}`,
        );
        assert.equal(history.total, 3);
      }
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('실행 중에 흘러온 압축 요약은 표시가 없어도 요약으로 알아본다', () => {
  const summary = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion.';
  const provider = new ClaudeSessionsProvider();
  for (const content of [summary, [{ type: 'text', text: summary }]]) {
    const normalized = provider.normalizeMessage({
      type: 'user',
      session_id: SESSION_ID,
      parent_tool_use_id: null,
      isSynthetic: true,
      message: { role: 'user', content },
    }, SESSION_ID);
    assert.equal(normalized.length, 1);
    assert.equal(normalized[0].isCompactSummary, true);
    assert.equal(normalized[0].role, 'assistant');
  }
  // 사용자가 그냥 쓴 글은 그대로다.
  const plain = provider.normalizeMessage({ type: 'user', session_id: SESSION_ID, message: { role: 'user', content: '안녕' } }, SESSION_ID);
  assert.equal(plain[0]?.isCompactSummary, undefined);
});

test('AI가 이미지를 읽을 때 붙는 안내문은 사용자 글로 나오지 않는다', () => {
  const provider = new ClaudeSessionsProvider();
  const normalize = (content: unknown, extra: Record<string, unknown> = {}) => provider.normalizeMessage({
    type: 'user', session_id: SESSION_ID, message: { role: 'user', content }, ...extra,
  }, SESSION_ID);
  const note = '[Image: original 225x2709, displayed at 214x2576. Multiply coordinates by 1.05 to map to original image.]';
  const sourceNote = '[Image: source: /tmp/images/1.png, original 2982x2070, displayed at 2300x1596.]';

  // 표시가 없어도 글 모양으로 알아본다.
  assert.equal(normalize(note).length, 0);
  assert.equal(normalize([{ type: 'text', text: note }, { type: 'text', text: sourceNote }]).length, 0);
  // 실행 중에 붙는 표시가 있으면 다른 안내문도 숨긴다.
  assert.equal(normalize([{ type: 'text', text: '다른 안내문' }], { isSynthetic: true }).length, 0);
  // 도구 결과는 그대로 남는다.
  const withResult = normalize([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }], { isSynthetic: true });
  assert.deepEqual(withResult.map((message) => message.kind), ['tool_result']);
  // 사용자가 안내문을 붙여 넣고 물어본 글은 보인다.
  assert.equal(normalize(`${note}\n이건 왜 뜨는 거야?`).length, 1);
});

test('the filler Claude Code writes when reopening an interrupted conversation is hidden', () => {
  const provider = new ClaudeSessionsProvider();
  const row = (model: string) => ({
    type: 'assistant',
    uuid: 'filler-1',
    message: { role: 'assistant', model, content: [{ type: 'text', text: 'No response requested.' }] },
  });
  assert.deepEqual(provider.normalizeMessage(row('<synthetic>'), SESSION_ID), []);
  // 모델이 정말 그렇게 말했다면 그대로 보인다.
  assert.equal(provider.normalizeMessage(row('claude-opus-5-5'), SESSION_ID).length, 1);
});
