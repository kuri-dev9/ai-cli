import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import test from 'node:test';

import { createShareTunnelService } from '@/modules/session-share/services/share-tunnel.service.js';

/** cloudflared 대신 로그를 흘려 주는 가짜 프로세스. */
function fakeTunnel() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    killed: false,
    kill() {
      child.killed = true;
      child.emit('exit', null);
      return true;
    },
  });
  return child;
}

test('cloudflared 로그에서 trycloudflare 주소를 읽어 켜진 상태가 된다', async () => {
  const child = fakeTunnel();
  const targets: string[] = [];
  const service = createShareTunnelService({
    waitForDns: async () => {},
    spawnTunnel: (target) => {
      targets.push(target);
      return child as unknown as ChildProcess;
    },
  });

  const starting = service.start('http://localhost:18200');
  assert.equal(service.getStatus().state, 'starting');
  // 같은 결과를 기다린다 — 두 번 눌러도 터널은 하나다.
  const again = service.start('http://localhost:18200');
  child.stderr.emit('data', Buffer.from('INF |  https://quiet-river-1234.trycloudflare.com  |\n'));
  // 주소만 나온 상태로는 아직 켜지지 않았다.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.getStatus().state, 'starting');
  child.stderr.emit('data', Buffer.from('INF Registered tunnel connection connIndex=0\n'));
  await new Promise((resolve) => setImmediate(resolve));

  const status = await starting;
  assert.deepEqual(status, { state: 'on', url: 'https://quiet-river-1234.trycloudflare.com', error: null });
  assert.equal((await again).url, status.url);
  assert.deepEqual(targets, ['http://localhost:18200']);

  service.stop();
  assert.equal(child.killed, true);
  assert.equal(service.getStatus().state, 'off');
});

test('cloudflared 가 없으면 설치 방법을 담은 오류가 된다', async () => {
  const child = fakeTunnel();
  const service = createShareTunnelService({ waitForDns: async () => {}, spawnTunnel: () => child as unknown as ChildProcess });

  const starting = service.start('http://localhost:18200');
  child.emit('error', Object.assign(new Error('spawn cloudflared ENOENT'), { code: 'ENOENT' }));

  const status = await starting;
  assert.equal(status.state, 'error');
  assert.match(status.error ?? '', /brew install cloudflared/);
});

test('주소가 나오기 전에 끝나면 오류로 남고, 켜진 뒤 죽어도 오류로 바뀐다', async () => {
  const first = fakeTunnel();
  const second = fakeTunnel();
  const children = [first, second];
  const service = createShareTunnelService({ waitForDns: async () => {}, spawnTunnel: () => children.shift() as unknown as ChildProcess });

  const failed = service.start('http://localhost:18200');
  first.emit('exit', 1);
  assert.equal((await failed).state, 'error');

  const ok = service.start('http://localhost:18200');
  second.stdout.emit('data', Buffer.from('https://a-b.trycloudflare.com'));
  second.stdout.emit('data', Buffer.from('Registered tunnel connection'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await ok).state, 'on');
  second.emit('exit', 1);
  assert.equal(service.getStatus().state, 'error');
});
