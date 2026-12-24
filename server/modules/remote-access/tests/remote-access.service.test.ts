import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createRemoteAccessService,
  formatRemoteAccessNotice,
  REMOTE_ACCESS_RETRY_DELAYS_MS,
} from '@/modules/remote-access/services/remote-access.service.js';
import type { ShareTunnelStatus } from '@/modules/session-share/index.js';

/** cloudflared 없이 상태만 바꿔 보는 가짜 터널. */
function createFakeTunnel() {
  let status: ShareTunnelStatus = { state: 'off', url: null, error: null };
  const listeners = new Set<(next: ShareTunnelStatus) => void>();
  const starts: string[] = [];
  /** 앞서 뜬 서버가 남긴 터널. 있으면 이어받는다. */
  const left: { url: string | null } = { url: null };
  const emit = (next: ShareTunnelStatus) => {
    status = next;
    for (const listener of listeners) listener(status);
  };
  return {
    starts,
    emit,
    left,
    port: {
      adopt: () => {
        if (!left.url) return false;
        emit({ state: 'on', url: left.url, error: null });
        return true;
      },
      getStatus: () => status,
      start: async (target: string) => {
        starts.push(target);
        emit({ state: 'starting', url: null, error: null });
        return status;
      },
      stop: () => {
        emit({ state: 'off', url: null, error: null });
        return status;
      },
      subscribe: (listener: (next: ShareTunnelStatus) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

function setup(initialConfig: Record<string, string> = {}) {
  const config = new Map(Object.entries(initialConfig));
  const tunnel = createFakeTunnel();
  const notices: string[] = [];
  const timers: Array<{ callback: () => void; ms: number; cleared: boolean }> = [];
  const service = createRemoteAccessService({
    tunnel: tunnel.port,
    readConfig: (key) => config.get(key) ?? null,
    writeConfig: (key, value) => config.set(key, value),
    isTelegramReady: () => true,
    sendNotice: async (text) => {
      notices.push(text);
      return true;
    },
    now: () => 1_000,
    setTimer: (callback, ms) => {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
  });
  return { service, tunnel, notices, timers, config };
}

describe('remote access', () => {
  it('reopens the tunnel on server start when it was left on, and sends the new address', () => {
    const { service, tunnel, notices } = setup({ 'remoteAccess.enabled': 'true', 'remoteAccess.lastUrl': 'https://old.trycloudflare.com' });
    service.initialize('http://localhost:18200');
    assert.deepEqual(tunnel.starts, ['http://localhost:18200']);

    tunnel.emit({ state: 'on', url: 'https://new.trycloudflare.com', error: null });
    assert.deepEqual(notices, [formatRemoteAccessNotice('https://new.trycloudflare.com')]);
  });

  it('takes over the tunnel a previous server left running, keeping the address and sending nothing', () => {
    const { service, tunnel, notices } = setup({ 'remoteAccess.enabled': 'true', 'remoteAccess.lastUrl': 'https://same.trycloudflare.com' });
    tunnel.left.url = 'https://same.trycloudflare.com';
    service.initialize('http://localhost:18200');
    assert.deepEqual(tunnel.starts, []);
    assert.equal(service.getState().tunnel.url, 'https://same.trycloudflare.com');
    assert.deepEqual(notices, []);
  });

  it('stays off on server start when it was not left on', () => {
    const { service, tunnel } = setup();
    service.initialize('http://localhost:18200');
    assert.deepEqual(tunnel.starts, []);
  });

  it('does not send the same address twice', async () => {
    const { service, tunnel, notices } = setup({ 'remoteAccess.lastUrl': 'https://same.trycloudflare.com' });
    service.initialize('http://localhost:18200');
    await service.enable('http://localhost:18200');
    tunnel.emit({ state: 'on', url: 'https://same.trycloudflare.com', error: null });
    assert.deepEqual(notices, []);
  });

  it('keeps quiet when notifications are off', async () => {
    const { service, tunnel, notices } = setup();
    service.initialize('http://localhost:18200');
    service.setNotifyTelegram(false);
    await service.enable('http://localhost:18200');
    tunnel.emit({ state: 'on', url: 'https://a.trycloudflare.com', error: null });
    assert.deepEqual(notices, []);
  });

  it('reopens a dropped tunnel after a growing delay', async () => {
    const { service, tunnel, timers } = setup();
    service.initialize('http://localhost:18200');
    await service.enable('http://localhost:18200');

    tunnel.emit({ state: 'error', url: null, error: 'Tunnel exited (code 1).' });
    assert.equal(timers[0].ms, REMOTE_ACCESS_RETRY_DELAYS_MS[0]);
    assert.equal(service.getState().retryAt, 1_000 + REMOTE_ACCESS_RETRY_DELAYS_MS[0]);
    timers[0].callback();
    assert.equal(tunnel.starts.length, 2);

    tunnel.emit({ state: 'error', url: null, error: 'again' });
    assert.equal(timers[1].ms, REMOTE_ACCESS_RETRY_DELAYS_MS[1]);
  });

  it('turning it off stops the tunnel and does not reopen it', async () => {
    const { service, tunnel, timers, config } = setup();
    service.initialize('http://localhost:18200');
    await service.enable('http://localhost:18200');
    service.disable();
    assert.equal(config.get('remoteAccess.enabled'), 'false');
    assert.equal(tunnel.port.getStatus().state, 'off');
    tunnel.emit({ state: 'error', url: null, error: 'late' });
    assert.equal(timers.length, 0);
  });

  it('turning the shared tunnel off from the session share screen also turns remote access off', async () => {
    const { service, tunnel, config } = setup();
    service.initialize('http://localhost:18200');
    await service.enable('http://localhost:18200');
    tunnel.port.stop();
    assert.equal(config.get('remoteAccess.enabled'), 'false');
    assert.equal(service.getState().enabled, false);
  });
});
