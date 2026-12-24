import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import { createShareTunnelService } from '@/modules/session-share/services/share-tunnel.service.js';

const TARGET = 'http://localhost:18200';
const URL_LINE = 'console.error("INF |  https://quiet-river-" + process.pid + ".trycloudflare.com  |");';
const READY_LINE = 'console.error("INF Registered tunnel connection connIndex=0");';
const STAY = 'setInterval(() => {}, 1000);';

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(condition(), '기다린 상태가 되지 않았다');
}

/** cloudflared 대신 진짜 프로세스로 도는 스크립트. 서버와 따로 사는지는 가짜 객체로 볼 수 없다. */
function setup(t: TestContext, body: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'share-tunnel-'));
  const command = path.join(directory, 'cloudflared');
  fs.writeFileSync(command, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  const stateFile = path.join(directory, 'tunnel-18200.json');
  const pids = new Set<number>();
  const readRecord = () => {
    const record = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { pid: number; target: string; url: string | null };
    pids.add(record.pid);
    return record;
  };
  t.after(() => {
    for (const pid of pids) if (isAlive(pid)) process.kill(pid);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return {
    stateFile,
    readRecord,
    /** 부를 때마다 새로 뜬 서버라고 본다. */
    createServer: (startTimeoutMs = 10_000) => createShareTunnelService({
      command, stateDirectory: directory, logDirectory: directory, waitForDns: async () => {}, startTimeoutMs, startPollMs: 20, alivePollMs: 40,
    }),
  };
}

test('주소와 연결 등록이 모두 나오면 켜지고, 두 번 눌러도 터널은 하나이며, 끄면 프로세스도 끝난다', async (t) => {
  const { createServer, readRecord, stateFile } = setup(t, `${URL_LINE}${READY_LINE}${STAY}`);
  const service = createServer();
  const starting = service.start(TARGET);
  assert.equal(service.getStatus().state, 'starting');
  const again = service.start(TARGET);

  const status = await starting;
  const { pid } = readRecord();
  assert.deepEqual(status, { state: 'on', url: `https://quiet-river-${pid}.trycloudflare.com`, error: null });
  assert.equal((await again).url, status.url);

  service.stop();
  assert.equal(service.getStatus().state, 'off');
  assert.equal(fs.existsSync(stateFile), false);
  await until(() => !isAlive(pid));
});

test('다시 뜬 서버는 돌던 터널을 같은 주소로 이어받고, 끌 수도 있다', async (t) => {
  const { createServer, readRecord } = setup(t, `${URL_LINE}${READY_LINE}${STAY}`);
  const { url } = await createServer().start(TARGET);
  const { pid } = readRecord();

  const next = createServer();
  assert.equal(next.adopt(TARGET), true);
  assert.deepEqual(next.getStatus(), { state: 'on', url, error: null });
  assert.equal((await next.start(TARGET)).url, url);
  assert.equal(readRecord().pid, pid);

  next.stop();
  await until(() => !isAlive(pid));
});

test('이어받은 터널이 죽으면 오류로 바뀐다', async (t) => {
  const { createServer, readRecord, stateFile } = setup(t, `${URL_LINE}${READY_LINE}${STAY}`);
  await createServer().start(TARGET);
  const next = createServer();
  next.adopt(TARGET);
  process.kill(readRecord().pid);
  await until(() => next.getStatus().state === 'error');
  assert.equal(fs.existsSync(stateFile), false);
});

test('주소를 받기 전에 서버가 내려갔으면 남은 프로세스를 끝내고 새로 연다', async (t) => {
  const { createServer, readRecord } = setup(t, STAY);
  void createServer().start(TARGET);
  const { pid } = readRecord();
  assert.equal(createServer().adopt(TARGET), false);
  await until(() => !isAlive(pid));
});

test('같은 번호를 다른 프로그램이 쓰고 있으면 이어받지도 끝내지도 않는다', (t) => {
  const { createServer, stateFile } = setup(t, STAY);
  // 이 테스트 자신의 번호. 잘못 끝내면 테스트가 죽는다.
  fs.writeFileSync(stateFile, JSON.stringify({ pid: process.pid, target: TARGET, url: 'https://old.trycloudflare.com' }));
  const service = createServer();
  assert.equal(service.adopt(TARGET), false);
  assert.equal(service.getStatus().state, 'off');
});

test('cloudflared 가 없으면 설치 방법을 담은 오류가 된다', async (t) => {
  const { stateFile } = setup(t, STAY);
  const directory = path.dirname(stateFile);
  const service = createShareTunnelService({ command: path.join(directory, 'none'), stateDirectory: directory, logDirectory: directory });
  const status = await service.start(TARGET);
  assert.equal(status.state, 'error');
  assert.match(status.error ?? '', /brew install cloudflared/);
});

test('주소가 나오기 전에 끝나거나 제때 나오지 않으면 오류로 남는다', async (t) => {
  const exits = setup(t, 'process.exit(1);');
  assert.match((await exits.createServer().start(TARGET)).error ?? '', /code 1/);

  const silent = setup(t, URL_LINE + STAY);
  const starting = silent.createServer(300).start(TARGET);
  const { pid } = silent.readRecord();
  assert.match((await starting).error ?? '', /in time/);
  await until(() => !isAlive(pid));
});
