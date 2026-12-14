import assert from 'node:assert/strict';
import test from 'node:test';

import { isClaudeProcessExitError, stopSupersededQuery } from '@/modules/providers/list/claude/claude-runtime.provider.js';

test('a Claude Code process exit is recognised as the run being gone', () => {
  // interrupt() rejects with this when the CLI was SIGTERMed during teardown
  // (exit 143). An abort that hits it has still stopped the run.
  assert.equal(isClaudeProcessExitError(new Error('Claude Code process exited with code 143')), true);
  assert.equal(isClaudeProcessExitError(new Error('Claude Code process terminated by signal SIGTERM')), true);
  assert.equal(isClaudeProcessExitError('Claude Code process exited with code 1'), true);
});

test('other errors are not treated as a process exit', () => {
  assert.equal(isClaudeProcessExitError(new Error('API Error: Can\'t reach the API server')), false);
  assert.equal(isClaudeProcessExitError(undefined), false);
});

test('a superseded run is interrupted first, then its input is released and the process closed', async () => {
  const calls: string[] = [];
  const outcome = await stopSupersededQuery(
    { interrupt: async () => { calls.push('interrupt'); }, close: () => { calls.push('close'); } },
    () => { calls.push('release'); },
  );
  assert.equal(outcome, 'closed');
  // 입력을 먼저 닫으면 interrupt() 가 "Query closed before response received" 로 실패한다.
  assert.deepEqual(calls, ['interrupt', 'release', 'close']);
});

test('a superseded run whose interrupt fails is still closed instead of left running', async () => {
  const calls: string[] = [];
  const outcome = await stopSupersededQuery(
    {
      interrupt: async () => { throw new Error('Query closed before response received'); },
      close: () => { calls.push('close'); },
    },
    () => { calls.push('release'); },
  );
  assert.equal(outcome, 'closed');
  assert.deepEqual(calls, ['release', 'close']);
});

test('a superseded run whose interrupt never answers is closed after the timeout', async () => {
  const calls: string[] = [];
  const outcome = await stopSupersededQuery(
    { interrupt: () => new Promise(() => {}), close: () => { calls.push('close'); } },
    null,
    { timeoutMs: 10 },
  );
  assert.equal(outcome, 'closed');
  assert.deepEqual(calls, ['close']);
});

test('a superseded run that already exited is not closed again', async () => {
  const calls: string[] = [];
  const outcome = await stopSupersededQuery(
    {
      interrupt: async () => { throw new Error('Claude Code process exited with code 143'); },
      close: () => { calls.push('close'); },
    },
    () => { calls.push('release'); },
  );
  assert.equal(outcome, 'exited');
  assert.deepEqual(calls, ['release']);
});
