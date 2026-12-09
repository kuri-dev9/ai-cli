import assert from 'node:assert/strict';
import test from 'node:test';

import { isClaudeProcessExitError } from '@/modules/providers/list/claude/claude-runtime.provider.js';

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
