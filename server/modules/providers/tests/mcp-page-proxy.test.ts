import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';

import { createMcpPageProxy, rewriteLocation, rewriteSetCookie } from '@/modules/providers/services/mcp-page-proxy.service.js';

const KEY = 'abcdef012345';

type Seen = { method?: string; url?: string; headers: http.IncomingHttpHeaders; bodyBytes: number };

/** 관리 페이지 역할. 받은 요청을 기록하고, 경로에 따라 쿠키·이동·본문을 돌려준다. */
async function startUpstream() {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const entry: Seen = { method: req.method, url: req.url, headers: req.headers, bodyBytes: 0 };
    seen.push(entry);
    req.on('data', (chunk: Buffer) => { entry.bodyBytes += chunk.length; });
    req.on('end', () => {
      if (req.url === '/login') {
        res.writeHead(302, { location: `http://${req.headers.host}/ui/`, 'set-cookie': ['sid=1; Path=/; HttpOnly', 'pref=2; Domain=127.0.0.1'] });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`got ${entry.bodyBytes}`);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, seen, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function startProxy(origin: string) {
  const app = express();
  app.use('/mcp-page', createMcpPageProxy({ resolveOrigin: async (key) => (key === KEY ? origin : null), ownCookieNames: ['aicli_mcp_page'] }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('요청을 넘기며 ai-cli 의 인증은 빼고, 전달 헤더와 대상 Host 를 붙인다', async () => {
  const upstream = await startUpstream();
  const proxy = await startProxy(upstream.origin);
  try {
    const response = await fetch(`${proxy.base}/mcp-page/${KEY}/api/run?x=1`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ai-cli-token',
        cookie: 'aicli_mcp_page=secret; sid=1',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'ai.example.trycloudflare.com',
        'x-forwarded-prefix': '/evil',
        origin: 'https://ai.example.trycloudflare.com',
      },
      body: 'hello',
    });
    assert.equal(await response.text(), 'got 5');
    const [seen] = upstream.seen;
    assert.equal(seen.url, '/api/run?x=1');
    assert.equal(seen.headers.host, upstream.origin.slice('http://'.length));
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(seen.headers.cookie, 'sid=1');
    assert.equal(seen.headers['x-forwarded-proto'], 'https');
    assert.equal(seen.headers['x-forwarded-host'], 'ai.example.trycloudflare.com');
    assert.equal(seen.headers['x-forwarded-prefix'], `/mcp-page/${KEY}`);
    assert.equal(seen.headers.origin, upstream.origin);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test('30MB 본문도 쌓지 않고 흘려 보낸다', async () => {
  const upstream = await startUpstream();
  const proxy = await startProxy(upstream.origin);
  try {
    const size = 30 * 1024 * 1024;
    const response = await fetch(`${proxy.base}/mcp-page/${KEY}/upload`, { method: 'POST', body: new Uint8Array(size) });
    assert.equal(await response.text(), `got ${size}`);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test('이동 주소와 쿠키 경로를 접두사 아래로 바꾸고, 모르는 열쇠는 넘기지 않는다', async () => {
  const upstream = await startUpstream();
  const proxy = await startProxy(upstream.origin);
  try {
    const response = await fetch(`${proxy.base}/mcp-page/${KEY}/login`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `/mcp-page/${KEY}/ui/`);
    assert.deepEqual(response.headers.getSetCookie(), [`sid=1; Path=/mcp-page/${KEY}/; HttpOnly`, `pref=2; Path=/mcp-page/${KEY}/`]);

    const bare = await fetch(`${proxy.base}/mcp-page/${KEY}`, { redirect: 'manual' });
    assert.equal(bare.headers.get('location'), `/mcp-page/${KEY}/`);
    assert.equal((await fetch(`${proxy.base}/mcp-page/000000000000/`)).status, 404);
    assert.equal((await fetch(`${proxy.base}/mcp-page/http:%2F%2Fevil.com/`)).status, 404);
    assert.equal(upstream.seen.length, 1);
  } finally {
    proxy.server.close();
    upstream.server.close();
  }
});

test('꺼진 관리 페이지는 502 로 알린다', async () => {
  const proxy = await startProxy('http://127.0.0.1:9');
  try {
    assert.equal((await fetch(`${proxy.base}/mcp-page/${KEY}/`)).status, 502);
  } finally {
    proxy.server.close();
  }
});

test('다른 곳으로 가는 이동 주소는 그대로 둔다', () => {
  assert.equal(rewriteLocation('https://example.com/x', 'http://127.0.0.1:1', '/p'), 'https://example.com/x');
  assert.equal(rewriteLocation('//example.com/x', 'http://127.0.0.1:1', '/p'), '//example.com/x');
  assert.equal(rewriteSetCookie('a=1; path=/api', '/p'), 'a=1; Path=/p/api');
});
