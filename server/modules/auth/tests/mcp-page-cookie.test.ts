import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, userDb } from '@/modules/database/index.js';

/**
 * `/mcp-page` 는 새 탭 링크라 Authorization 을 붙일 수 없어 쿠키로 로그인을 본다.
 * 그 쿠키가 API 를 여는 열쇠가 되면 안 되고, API 토큰이 쿠키를 대신해서도 안 된다.
 */
test('MCP 페이지 쿠키는 그 경로만 열고 API 는 열지 못한다', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'mcp-page-cookie-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    const user = userDb.createUser('owner', 'hash');
    const { issueMcpPageCookie, requireMcpPageCookie, authenticateToken, generateToken } = await import('../auth.middleware.js');

    const fakeResponse = () => {
      const state = { status: 200, headers: {} as Record<string, string[]> };
      const res = {
        append(name: string, value: string) { (state.headers[name] ??= []).push(value); return res; },
        setHeader() { return res; },
        status(code: number) { state.status = code; return res; },
        type() { return res; },
        send() { return res; },
        json() { return res; },
      };
      return { res, state };
    };
    const run = async (middleware: (req: unknown, res: unknown, next: () => void) => unknown, req: Record<string, unknown>) => {
      const { res, state } = fakeResponse();
      let passed = false;
      await middleware({ query: {}, headers: {}, ...req }, res, () => { passed = true; });
      return { passed, state };
    };

    const issued = await run(issueMcpPageCookie, { user: { id: user.id }, headers: { 'x-forwarded-proto': 'https' } });
    const cookie = issued.state.headers['Set-Cookie']?.[0] ?? '';
    assert.match(cookie, /^aicli_mcp_page=[^;]+; Path=\/mcp-page; Max-Age=43200; HttpOnly; SameSite=Strict; Secure$/u);
    const pageToken = cookie.split(';')[0].split('=')[1];

    assert.equal((await run(requireMcpPageCookie, { headers: { cookie: `other=1; aicli_mcp_page=${pageToken}` } })).passed, true);
    assert.equal((await run(requireMcpPageCookie, { headers: {} })).state.status, 401);
    // API 토큰을 쿠키 자리에 넣어도 열리지 않는다.
    const apiToken = generateToken({ id: user.id, username: 'owner' });
    assert.equal((await run(requireMcpPageCookie, { headers: { cookie: `aicli_mcp_page=${apiToken}` } })).passed, false);
    // 쿠키 토큰으로 API 를 부르면 막힌다.
    const api = await run(authenticateToken, { headers: { authorization: `Bearer ${pageToken}` } });
    assert.equal(api.passed, false);
    assert.equal(api.state.status, 401);
    assert.equal((await run(authenticateToken, { headers: { authorization: `Bearer ${apiToken}` } })).passed, true);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
