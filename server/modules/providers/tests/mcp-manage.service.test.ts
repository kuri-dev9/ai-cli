import assert from 'node:assert/strict';
import test from 'node:test';

import { createMcpManageService, listConfiguredServers, mcpPageKey } from '@/modules/providers/services/mcp-manage.service.js';
import type { ProviderMcpServer } from '@/shared/types.js';

const LOCAL = 'http://127.0.0.1:20006';
const STATUS = {
  protocol: 'mcp-manage/1',
  description: ' 서버에 명령을 실행한다 ',
  version: '0.1.0',
  latest: '0.2.0',
  startedAt: '2026-12-16T00:00:00Z',
  adminUrl: '/ui/',
  actions: ['update', 'restart', 'delete-everything'],
  state: 'idle',
};

const server = (overrides: Partial<ProviderMcpServer> = {}): ProviderMcpServer => ({
  provider: 'claude', name: 'eumforge', scope: 'user', transport: 'http', url: `${LOCAL}/mcp`, ...overrides,
});

function createService(servers: ProviderMcpServer[], reply: () => unknown = () => STATUS) {
  const requests: { url: string; method?: string; headers: Record<string, string> }[] = [];
  const clock = { now: 0 };
  const service = createMcpManageService({
    listServers: async () => servers,
    request: async (url, init) => {
      requests.push({ url, method: init.method, headers: init.headers as Record<string, string> });
      const body = reply();
      if (body instanceof Response) return body;
      return new Response(JSON.stringify(body), { status: init.method === 'POST' ? 202 : 200 });
    },
    environment: { EUM_TOKEN: 'secret' },
    now: () => clock.now,
  });
  return { service, requests, clock };
}

test('여러 CLI 에 등록된 같은 서버를 하나로 묶고, 키가 있는 설정의 헤더로 묻는다', async () => {
  const { service, requests } = createService([server(), server({ provider: 'codex', bearerTokenEnvVar: 'EUM_TOKEN' })]);
  assert.deepEqual(await service.listManagedServers(), [{
    id: LOCAL, name: 'eumforge', description: '서버에 명령을 실행한다', version: '0.1.0', latest: '0.2.0', adminUrl: `${LOCAL}/ui/`,
    pages: [{ label: null, url: `${LOCAL}/ui/` }],
    actions: ['update', 'restart'], state: 'idle', step: undefined, error: undefined, updateUnavailable: undefined, restartRequired: false, notice: undefined,
  }]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, `${LOCAL}/manage/status`);
  assert.equal(requests[0]?.headers.Authorization, 'Bearer secret');
  assert.equal(requests[0]?.headers['X-MCP-Manage'], '1');
});

test('외부 서버와 stdio 서버에는 묻지 않고, 규격을 모르는 서버는 목록에서 뺀다', async () => {
  const external = createService([
    server({ url: 'https://mcp.example.com/mcp' }),
    server({ url: 'http://127.0.0.1.example.com/mcp' }),
    server({ transport: 'stdio', url: undefined, command: 'x' }),
  ]);
  assert.deepEqual(await external.service.listManagedServers(), []);
  assert.equal(external.requests.length, 0);
  assert.deepEqual(await createService([server()], () => new Response('Not Found', { status: 404 })).service.listManagedServers(), []);
  assert.deepEqual(await createService([server()], () => ({ status: 'ok' })).service.listManagedServers(), []);
});

test('관리 화면 주소는 http(s) 만 받는다', async () => {
  const { service } = createService([server()], () => ({ ...STATUS, adminUrl: 'javascript:alert(1)' }));
  assert.equal((await service.listManagedServers())[0]?.adminUrl, null);
});

test('등록되지 않은 주소나 지원하지 않는 작업은 요청을 보내지 않는다', async () => {
  const { service, requests } = createService([server()], () => ({ ...STATUS, actions: ['restart'] }));
  await service.listManagedServers();
  await assert.rejects(service.runAction('http://127.0.0.1:1', 'restart'), { code: 'MCP_MANAGE_UNSUPPORTED' });
  await assert.rejects(service.runAction(LOCAL, 'update'), { code: 'MCP_MANAGE_UNSUPPORTED' });
  assert.equal(requests.filter(({ method }) => method === 'POST').length, 0);
});

test('재시작은 시작 시각이 바뀔 때까지 재시작 중이고, 오래 안 돌아오면 응답 없음이다', async () => {
  let reply: () => unknown = () => STATUS;
  const { service, clock } = createService([server()], () => reply());
  const readState = async () => (await service.listManagedServers())[0]?.state;
  await service.listManagedServers();
  await service.runAction(LOCAL, 'restart');
  assert.equal(await readState(), 'restarting');
  reply = () => { throw new Error('ECONNREFUSED'); };
  assert.equal(await readState(), 'restarting');
  clock.now = 10 * 60_000;
  assert.equal(await readState(), 'offline');
  reply = () => ({ ...STATUS, version: '0.2.0', startedAt: '2026-12-16T01:00:00Z' });
  assert.equal(await readState(), 'idle');
  assert.equal((await service.listManagedServers())[0]?.latest, null);
});

test('서버가 거절하면 그 이유를 그대로 알린다', async () => {
  let reply: () => unknown = () => STATUS;
  const { service } = createService([server()], () => reply());
  await service.listManagedServers();
  reply = () => new Response(JSON.stringify({ error: '이미 업데이트 중입니다' }), { status: 409 });
  await assert.rejects(service.runAction(LOCAL, 'update'), { message: '이미 업데이트 중입니다' });
});

test('업데이트하느라 잠깐 끊긴 서버는 업데이트 중이고, 오래 끊기면 응답 없음이다', async () => {
  let reply: () => unknown = () => ({ ...STATUS, state: 'updating', step: '컨테이너 교체' });
  const { service, clock } = createService([server()], () => reply());
  await service.listManagedServers();
  reply = () => { throw new Error('ECONNREFUSED'); };
  clock.now = 4 * 60_000;
  assert.equal((await service.listManagedServers())[0]?.state, 'updating');
  clock.now = 6 * 60_000;
  assert.equal((await service.listManagedServers())[0]?.state, 'offline');
});

test('업데이트할 수 없는 이유를 그대로 넘긴다', async () => {
  const { service } = createService([server()], () => ({ ...STATUS, actions: ['restart'], updateUnavailable: '도우미가 꺼져 있습니다' }));
  assert.equal((await service.listManagedServers())[0]?.updateUnavailable, '도우미가 꺼져 있습니다');
});

test('한 프로젝트에만 등록한 서버도 찾고, 읽지 못한 설정은 건너뛴다', async () => {
  const servers = await listConfiguredServers([{
    listServersForScope: async (scope, options) => {
      if (scope === 'user') return [server()];
      if (scope === 'local' && options?.workspacePath === '/sori') return [server({ name: 'soriforge', scope, url: 'http://127.0.0.1:8010/mcp' })];
      if (options?.workspacePath === '/broken') throw new Error('깨진 설정');
      return [];
    },
  }], ['/broken', '/sori']);
  assert.deepEqual(servers.map(({ name }) => name), ['eumforge', 'soriforge']);
});

test('추가 페이지는 이름이 있고 이 컴퓨터·사설망 주소인 것만 ai-cli 경로로 바꾸고, 그 origin 만 넘겨 준다', async () => {
  const { service, requests } = createService([server()], () => ({
    ...STATUS,
    proxyable: true,
    pages: [
      { label: 'AI 그림', url: 'http://127.0.0.1:20030/?tab=new' },
      { label: '바깥', url: 'https://evil.example.com/' },
      { url: 'http://127.0.0.1:20031/' },
      { label: '스크립트', url: 'javascript:alert(1)' },
    ],
  }));
  const picture = mcpPageKey('http://127.0.0.1:20030');
  assert.deepEqual((await service.listManagedServers())[0]?.pages, [
    { label: null, url: `/mcp-page/${mcpPageKey(LOCAL)}/ui/` },
    { label: 'AI 그림', url: `/mcp-page/${picture}/?tab=new` },
  ]);
  assert.equal(await service.resolvePageOrigin(picture), 'http://127.0.0.1:20030');
  assert.equal(await service.resolvePageOrigin(mcpPageKey('https://evil.example.com')), null);
  assert.equal(await service.resolvePageOrigin(mcpPageKey('http://127.0.0.1:20031')), null);
  // 모르는 열쇠면 다시 한 번 물어본 뒤에 거절한다.
  assert.equal(requests.length, 3);
});

test('ai-cli 가 막 다시 떠 아무것도 모를 때도 열쇠를 찾는다', async () => {
  const { service } = createService([server()], () => ({ ...STATUS, proxyable: true }));
  assert.equal(await service.resolvePageOrigin(mcpPageKey(LOCAL)), LOCAL);
});

test('proxyable 을 밝히지 않은 서버의 페이지는 ai-cli 를 거치지 않고 주소 그대로 연다', async () => {
  const { service } = createService([server()], () => ({ ...STATUS, pages: [{ label: 'AI 그림', url: 'http://127.0.0.1:20030/' }] }));
  assert.deepEqual((await service.listManagedServers())[0]?.pages, [
    { label: null, url: `${LOCAL}/ui/` },
    { label: 'AI 그림', url: 'http://127.0.0.1:20030/' },
  ]);
  assert.equal(await service.resolvePageOrigin(mcpPageKey(LOCAL)), null);
});

test('재시작이 빌드부터 하면 그동안 단계가 보이고, 빌드가 실패해 예전 빌드로 남으면 바로 실패로 보인다', async () => {
  let reply: () => unknown = () => STATUS;
  const { service, clock } = createService([server()], () => reply());
  await service.listManagedServers();
  await service.runAction(LOCAL, 'restart');
  reply = () => ({ ...STATUS, state: 'restarting', step: '빌드 중' });
  clock.now = 3 * 60_000;
  const building = (await service.listManagedServers())[0];
  assert.equal(building?.state, 'restarting');
  assert.equal(building?.step, '빌드 중');
  // 예전 프로세스가 그대로 답하므로 시작 시각은 같다. 그래도 실패는 기다리지 않고 알린다.
  reply = () => ({ ...STATUS, state: 'failed', error: '빌드 실패: tsc 오류' });
  const failed = (await service.listManagedServers())[0];
  assert.equal(failed?.state, 'failed');
  assert.equal(failed?.error, '빌드 실패: tsc 오류');
});

test('서버가 스스로 푼 일(notice)을 그대로 넘긴다', async () => {
  const { service } = createService([server()], () => ({ ...STATUS, notice: '커밋하지 않은 변경 2개를 stash@{0}에 보관했습니다' }));
  assert.equal((await service.listManagedServers())[0]?.notice, '커밋하지 않은 변경 2개를 stash@{0}에 보관했습니다');
});
