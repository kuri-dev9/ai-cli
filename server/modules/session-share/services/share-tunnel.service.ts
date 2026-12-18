/**
 * 공유 링크를 바깥에서 열 수 있게 하는 터널.
 *
 * `cloudflared tunnel --url` 의 quick tunnel 을 서버 프로세스 하나에 하나만 띄운다.
 * 계정·설정 없이 `https://<임의>.trycloudflare.com` 주소가 생기고, 그 주소가
 * 이 서버로 그대로 이어진다. 주소는 켤 때마다 바뀌므로 저장하지 않고, 화면이
 * 링크를 그릴 때마다 지금 주소를 받아 쓴다. 서버가 꺼지면 터널도 같이 내린다.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { Resolver } from 'node:dns/promises';

export type ShareTunnelStatus = {
  state: 'off' | 'starting' | 'on' | 'error';
  url: string | null;
  error: string | null;
};

type ShareTunnelDependencies = {
  spawnTunnel: (target: string) => ChildProcess;
  /** 발급된 이름이 DNS 에 올라올 때까지 기다린다. 끝내 안 올라와도 그냥 넘어간다. */
  waitForDns: (url: string) => Promise<void>;
  startTimeoutMs: number;
};

const TUNNEL_URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const TUNNEL_READY_PATTERN = /Registered tunnel connection/i;

const defaultSpawnTunnel = (target: string): ChildProcess => {
  const args = ['tunnel', '--no-autoupdate', '--url', target];
  // 이 서버의 https 는 자체 인증서라 cloudflared 가 검증하면 붙지 못한다.
  if (target.startsWith('https:')) {
    args.push('--no-tls-verify');
  }
  return spawn(process.env.CLOUDFLARED_PATH || 'cloudflared', args, { stdio: ['ignore', 'pipe', 'pipe'] });
};

/**
 * quick tunnel 의 이름은 연결이 붙은 뒤 몇 초 지나야 DNS 에 생긴다. 그 전에
 * 링크를 열면 "주소를 찾을 수 없음" 이 나고, 그 실패가 OS DNS 캐시에 남아 한동안
 * 계속 안 열린다. 로컬 리졸버를 건드리지 않게 공개 DNS 에 직접 물어보며 기다린다.
 */
const defaultWaitForDns = async (url: string): Promise<void> => {
  const resolver = new Resolver({ timeout: 2_000, tries: 1 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  const hostname = new URL(url).hostname;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      if ((await resolver.resolve4(hostname)).length > 0) {
        return;
      }
    } catch {
      // 아직 없다.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
};

export function createShareTunnelService(dependencies: Partial<ShareTunnelDependencies> = {}) {
  const {
    spawnTunnel = defaultSpawnTunnel,
    waitForDns = defaultWaitForDns,
    startTimeoutMs = 45_000,
  } = dependencies;

  let child: ChildProcess | null = null;
  let status: ShareTunnelStatus = { state: 'off', url: null, error: null };
  let pending: Promise<ShareTunnelStatus> | null = null;
  // 상태가 바뀔 때마다 알린다. 외부 연결 화면이 끊김을 보고 다시 켜고, 새 주소를 알린다.
  const listeners = new Set<(next: ShareTunnelStatus) => void>();
  const setStatus = (next: ShareTunnelStatus) => {
    status = next;
    for (const listener of listeners) {
      try {
        listener(status);
      } catch (error) {
        console.error('[ShareTunnel] status listener failed', error);
      }
    }
  };

  const stop = (): ShareTunnelStatus => {
    const current = child;
    child = null;
    pending = null;
    setStatus({ state: 'off', url: null, error: null });
    current?.kill();
    return status;
  };

  process.once('exit', () => child?.kill());

  return {
    getStatus(): ShareTunnelStatus {
      return status;
    },

    /** 이미 켜져 있으면 그 주소를, 켜는 중이면 같은 결과를 기다린다. */
    start(target: string): Promise<ShareTunnelStatus> {
      if (status.state === 'on') {
        return Promise.resolve(status);
      }
      if (pending) {
        return pending;
      }

      setStatus({ state: 'starting', url: null, error: null });
      pending = new Promise<ShareTunnelStatus>((resolve) => {
        let tunnel: ChildProcess;
        try {
          tunnel = spawnTunnel(target);
        } catch (error) {
          pending = null;
          setStatus({ state: 'error', url: null, error: error instanceof Error ? error.message : String(error) });
          resolve(status);
          return;
        }
        child = tunnel;

        let settled = false;
        const settle = (next: ShareTunnelStatus) => {
          if (child !== tunnel) {
            return; // 그 사이 꺼졌거나 다시 켜졌다.
          }
          setStatus(next);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            pending = null;
            resolve(status);
          }
        };

        const timer = setTimeout(() => {
          tunnel.kill();
          settle({ state: 'error', url: null, error: 'Tunnel did not report a public URL in time.' });
          child = null;
        }, startTimeoutMs);

        // cloudflared 는 발급된 주소를 stderr 로그에 찍는다. 두 출력 모두 본다.
        // 주소는 연결이 붙기 전에 먼저 찍히므로, 그때 링크를 주면 받은 사람이
        // 아직 없는 주소를 연다. 연결이 등록됐다는 줄까지 보고 켜진 것으로 본다.
        let url: string | null = null;
        let ready = false;
        const onData = (chunk: Buffer) => {
          const text = chunk.toString();
          url ??= text.match(TUNNEL_URL_PATTERN)?.[0] ?? null;
          if (url && !ready && TUNNEL_READY_PATTERN.test(text)) {
            ready = true;
            const readyUrl = url;
            void waitForDns(readyUrl).then(() => settle({ state: 'on', url: readyUrl, error: null }));
          }
        };
        tunnel.stdout?.on('data', onData);
        tunnel.stderr?.on('data', onData);

        tunnel.on('error', (error: NodeJS.ErrnoException) => {
          const message = error.code === 'ENOENT'
            ? 'cloudflared is not installed. Install it with: brew install cloudflared'
            : error.message;
          settle({ state: 'error', url: null, error: message });
          child = null;
        });
        tunnel.on('exit', (code) => {
          settle({ state: 'error', url: null, error: `Tunnel exited (code ${code ?? 'null'}).` });
          if (child === tunnel) {
            child = null;
          }
        });
      });
      return pending;
    },

    stop,

    /** 상태가 바뀔 때마다 부른다. 돌려준 함수를 부르면 그만 듣는다. */
    subscribe(listener: (next: ShareTunnelStatus) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const shareTunnelService = createShareTunnelService();
