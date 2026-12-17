import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { createClaudeTurnTracker } from '@/modules/providers/list/claude/claude-turn-tracker.js';

const init = { type: 'system', subtype: 'init' };
const answer = { type: 'assistant' };
const result = { type: 'result', num_turns: 1 };
const notificationResult = { type: 'result', num_turns: 1, origin: { kind: 'task-notification' } };
const emptyNotificationResult = { ...notificationResult, num_turns: 0 };
const tasks = (...types: string[]) => ({
  type: 'system', subtype: 'background_tasks_changed', tasks: types.map((task_type) => ({ task_type })),
});

function track() {
  const events: string[] = [];
  const tracker = createClaudeTurnTracker({
    onSettled: (wasOpen) => events.push(wasOpen ? 'complete' : 'idle'),
    onReopened: () => events.push('reopen'),
    settleDelayMs: 30,
    reopenDelayMs: 10,
  });
  const feed = (...messages: Parameters<typeof tracker.observe>[0][]) => messages.forEach((message) => tracker.observe(message));
  return { events, feed, tracker };
}

test('an ordinary turn completes on its result', () => {
  const { events, feed } = track();
  feed(init, answer, result);
  assert.deepEqual(events, ['complete']);
});

test('results for tasks stopped by a restart do not end the resumed turn', async () => {
  const { events, feed, tracker } = track();
  feed(init, emptyNotificationResult, init, emptyNotificationResult, init);
  await sleep(60);
  assert.deepEqual(events, []);
  assert.equal(tracker.isOpen(), true);
  feed(answer, result);
  assert.deepEqual(events, ['complete']);
});

test('a run stays open while its subagents work and the model reports on them', async () => {
  const { events, feed } = track();
  feed(init, tasks('local_agent', 'local_agent'), answer, result);
  await sleep(60);
  feed(tasks('local_agent'), tasks(), init, emptyNotificationResult, init);
  // 느린 모델은 여기서 오래 생각한다. 그동안에도 끝난 것으로 보이면 안 된다.
  await sleep(60);
  assert.deepEqual(events, []);
  feed(answer, notificationResult);
  assert.deepEqual(events, ['complete']);
});

test('subagents that vanish without a report still let the run complete', async () => {
  const { events, feed } = track();
  feed(init, tasks('local_agent'), answer, result, tasks());
  await sleep(60);
  assert.deepEqual(events, ['complete']);
});

test('a background shell does not hold the run open, and its report reopens it before the first token', async () => {
  const { events, feed } = track();
  feed(init, tasks('local_bash'), answer, result);
  assert.deepEqual(events, ['complete']);
  feed(tasks(), init);
  await sleep(40);
  assert.deepEqual(events, ['complete', 'reopen']);
  feed(answer, notificationResult);
  assert.deepEqual(events, ['complete', 'reopen', 'complete']);
});

test('an empty turn after completion does not flash the run open', async () => {
  const { events, feed } = track();
  feed(init, answer, result, init, emptyNotificationResult);
  await sleep(60);
  assert.deepEqual(events, ['complete', 'idle']);
});

test('nothing fires once the tracker is disposed', async () => {
  const { events, feed, tracker } = track();
  feed(init, tasks('local_agent'), answer, result, tasks());
  tracker.dispose();
  await sleep(60);
  assert.deepEqual(events, []);
});
