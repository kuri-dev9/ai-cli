import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';
import type { NextFunction, Request, Response } from 'express';

import { createRequestBodyGate, readBodyParserError } from '../request-body.middleware.js';

/** 본문을 받은 그대로 돌려주는 작은 서버. 로그인 여부는 헤더 하나로 흉내 낸다. */
async function startServer() {
  const app = express();
  app.use('/api', createRequestBodyGate({
    publicPrefixes: ['/auth'],
    isAuthenticated: (request) => request.headers['x-test-login'] === 'yes',
  }));
  app.post('/api/*', (request, response) => {
    response.json({ body: request.body ?? null });
  });
  app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    const bodyError = readBodyParserError(error);
    if (!bodyError) {
      next(error);
      return;
    }
    response.status(bodyError.status).json({ code: bodyError.code });
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

const post = (url: string, body: string, headers: Record<string, string> = {}) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body,
});

test('로그인한 요청의 본문은 읽는다', async () => {
  const server = await startServer();
  try {
    const response = await post(`${server.url}/api/projects`, '{"a":1}', { 'x-test-login': 'yes' });
    assert.deepEqual(await response.json(), { body: { a: 1 } });
  } finally {
    await server.close();
  }
});

test('로그인하지 않은 요청의 본문은 읽지 않는다', async () => {
  const server = await startServer();
  try {
    const response = await post(`${server.url}/api/projects`, '{"a":1}');
    assert.deepEqual(await response.json(), { body: null });
  } finally {
    await server.close();
  }
});

test('공개 경로는 1MB 까지만 읽고, 넘으면 413 을 낸다', async () => {
  const server = await startServer();
  try {
    const small = await post(`${server.url}/api/auth/login`, '{"username":"u"}');
    assert.deepEqual(await small.json(), { body: { username: 'u' } });

    const big = await post(`${server.url}/api/auth/login`, JSON.stringify({ blob: 'x'.repeat(2 * 1024 * 1024) }));
    assert.equal(big.status, 413);
    assert.deepEqual(await big.json(), { code: 'PAYLOAD_TOO_LARGE' });
  } finally {
    await server.close();
  }
});

test('깨진 JSON 은 400 으로 알린다', async () => {
  const server = await startServer();
  try {
    const response = await post(`${server.url}/api/projects`, '{bad', { 'x-test-login': 'yes' });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { code: 'INVALID_REQUEST_BODY' });
  } finally {
    await server.close();
  }
});
