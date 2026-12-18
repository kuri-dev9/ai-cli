import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createElicitationHandler,
  getPendingApprovalsForSession,
  resolveToolApproval,
  toElicitationResult,
} from '@/modules/providers/list/claude/claude-runtime.provider.js';

/**
 * MCP 서버가 도구 실행 중에 사람에게 입력을 묻는 요청(elicitation)을 다룬다.
 * 콜백이 없으면 SDK 가 스스로 거절하므로, 요청을 화면에 보내고 화면의 답을
 * MCP 결과로 바꾸는 흐름을 확인한다. 답은 `chat.permission-response` 가 닿는
 * 같은 resolver(resolveToolApproval) 로 넣는다.
 */

const SESSION_ID = 'app-elicitation-session';

type SentMessage = Record<string, unknown>;

const form = {
  serverName: 'vault',
  message: 'Which target should this write to?',
  mode: 'form' as const,
  requestedSchema: {
    type: 'object',
    properties: { target: { type: 'string', enum: ['prod', 'dev'] }, count: { type: 'integer' } },
    required: ['target'],
  },
};

function createHarness(timeoutMs?: number) {
  const sent: SentMessage[] = [];
  const notifications: unknown[] = [];
  const handler = createElicitationHandler({
    ws: { send: (message: unknown) => { sent.push(message as SentMessage); } },
    emitNotification: (event: unknown) => { notifications.push(event); },
    getSessionIds: () => ({ appSessionId: SESSION_ID, streamSessionId: 'provider-session' }),
    sessionSummary: 'test session',
    timeoutMs,
  });
  return { handler, sent, notifications };
}

function findRequest(sent: SentMessage[]): SentMessage {
  const request = sent.find((message) => message.kind === 'permission_request');
  assert.ok(request, 'permission_request 를 보내지 않았다');
  return request;
}

test('elicitation 은 폼을 실은 McpElicitation 승인 요청으로 화면에 간다', async () => {
  const { handler, sent, notifications } = createHarness();
  const pending = handler(form, { signal: new AbortController().signal, requestId: 'ctl-1' });
  const request = findRequest(sent);
  assert.equal(request.toolName, 'McpElicitation');
  const input = request.input as Record<string, unknown>;
  assert.deepEqual(input.requestedSchema, form.requestedSchema);
  assert.equal(input.message, form.message);
  assert.equal(input.mode, 'form');
  // 다른 승인처럼 만료 시각을 실어 화면이 남은 시간을 보여 준다.
  assert.equal(typeof request.expiresAt, 'string');
  assert.equal(notifications.length, 1);

  // 대기 목록에 있어야 새로 고친 탭이 다시 띄운다.
  const listed = getPendingApprovalsForSession(SESSION_ID);
  const entry = listed.find((item: { requestId: string }) => item.requestId === request.requestId);
  assert.ok(entry);
  assert.equal(entry.toolName, 'McpElicitation');
  assert.equal(entry.expiresAt, request.expiresAt);

  resolveToolApproval(request.requestId as string, { allow: false });
  assert.deepEqual(await pending, { action: 'decline' });
});

test('제출한 폼은 내용과 함께 accept 이고, 요청을 거둔다', async () => {
  const { handler, sent } = createHarness();
  const pending = handler(form, { signal: new AbortController().signal, requestId: 'ctl-1' });
  const request = findRequest(sent);
  resolveToolApproval(request.requestId as string, {
    allow: true,
    updatedInput: { content: { target: 'dev', count: 3, tags: ['a', 'b'], stray: { nested: true }, bad: [1] } },
  });
  // 평평한 값과 문자열 목록만 남는다.
  assert.deepEqual(await pending, { action: 'accept', content: { target: 'dev', count: 3, tags: ['a', 'b'] } });
  assert.ok(sent.some((message) => message.kind === 'permission_resolved' && message.requestId === request.requestId));
  assert.equal(getPendingApprovalsForSession(SESSION_ID).some((item: { requestId: string }) => item.requestId === request.requestId), false);
});

test('중단은 cancel 이다. accept 나 decline 으로 지어내지 않는다', async () => {
  const { handler, sent } = createHarness();
  const controller = new AbortController();
  const pending = handler(form, { signal: controller.signal, requestId: 'ctl-1' });
  const request = findRequest(sent);
  controller.abort();
  assert.deepEqual(await pending, { action: 'cancel' });
  assert.ok(sent.some((message) => message.kind === 'permission_cancelled' && message.requestId === request.requestId));
  assert.equal(sent.some((message) => message.kind === 'permission_resolved'), false);
});

test('만료되면 요청을 닫고 cancel 로 답한다 (null 이 아니다)', async () => {
  const { handler, sent } = createHarness(20);
  const result = await handler(form, { signal: new AbortController().signal, requestId: 'ctl-1' });
  assert.deepEqual(result, { action: 'cancel' });
  const cancelled = sent.find((message) => message.kind === 'permission_cancelled');
  assert.equal(cancelled?.reason, 'timeout');
});

test('URL 요청은 내용 없이 accept 한다', async () => {
  const { handler, sent } = createHarness();
  const pending = handler({
    serverName: 'auth',
    message: 'Sign in to continue.',
    mode: 'url',
    url: 'https://example.test/login',
    elicitationId: 'e1',
  }, { signal: new AbortController().signal, requestId: 'ctl-1' });
  const request = findRequest(sent);
  assert.equal((request.input as Record<string, unknown>).url, 'https://example.test/login');
  resolveToolApproval(request.requestId as string, { allow: true, updatedInput: { content: { x: 'y' } } });
  assert.deepEqual(await pending, { action: 'accept' });
});

test('toElicitationResult 는 어떤 답에도 null 을 돌려주지 않는다', () => {
  assert.deepEqual(toElicitationResult(null, 'form'), { action: 'cancel' });
  assert.deepEqual(toElicitationResult(undefined, 'url'), { action: 'cancel' });
  assert.deepEqual(toElicitationResult({ cancelled: true }, 'form'), { action: 'cancel' });
  assert.deepEqual(toElicitationResult({ allow: false }, 'url'), { action: 'decline' });
  assert.deepEqual(toElicitationResult({ allow: true }, 'form'), { action: 'accept', content: {} });
});
