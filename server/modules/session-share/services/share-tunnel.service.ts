/**
 * 공유 링크를 바깥에서 열 수 있게 하는 터널.
 *
 * `cloudflared tunnel --url` 의 quick tunnel 을 서버 포트 하나에 하나만 띄운다.
 * 계정·설정 없이 `https://<임의>.trycloudflare.com` 주소가 생기고, 그 주소가
 * 이 서버로 그대로 이어진다.
 *
 * 주소는 cloudflared 를 새로 띄울 때마다 바뀐다. 그래서 서버와 따로 살게 띄우고,
 * 서버가 다시 뜨면 `.run/tunnel-<포트>.json` 을 보고 돌던 것을 이어받는다. 서버를
 * 재시작하거나 꺼도 주소는 그대로고, 화면에서 끄거나 `./ac.sh tunnel off` 를 해야 닫힌다.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';

import { findApplicationRoot, getModuleDirectory } from '@/shared/utils.js';

export type ShareTunnelStatus = {
  state: 'off' | 'starting' | 'on' | 'error';
  url: string | null;
  error: string | null;
};

type ShareTunnelDependencies = {
  /** 실행할 cloudflared. */
  command: string;
  /** 도는 터널의 기록을 두는 폴더. `ac.sh` 도 읽는다. */
  stateDirectory: string;
  logDirectory: string;
  /** 발급된 이름이 DNS 에 올라올 때까지 기다린다. 끝내 안 올라와도 그냥 넘어간다. */
  waitForDns: (url: string) => Promise<void>;
  startTimeoutMs: number;
  /** 로그에 주소가 나왔는지, 터널이 살아 있는지 보는 간격. */
  startPollMs: number;
  alivePollMs: number;
};

/** 주소는 연결이 붙은 뒤에 적는다. 그 전에 서버가 내려갔으면 null 이다. */
type TunnelRecord = { pid: number; target: string; url: string | null };

const TUNNEL_URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const TUNNEL_READY_PATTERN = /Registered tunnel connection/i;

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

/**
 * 그 번호의 프로세스가 우리가 띄운 터널인지 본다. 재부팅 뒤 같은 번호를 다른
 * 프로그램이 쓰고 있을 수 있고, 사용자가 다른 포트로 따로 띄운 cloudflared 를
 * 건드려서도 안 되므로 명령줄의 연결 대상까지 맞춘다.
 */
function isTunnelProcess({ pid, target }: Pick<TunnelRecord, 'pid' | 'target'>): boolean {
  try {
    const command = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    const words = command.trim().split(/\s+/);
    return words.includes('tunnel') && words[words.indexOf('--url') + 1] === target;
  } catch {
    return false; // 그런 프로세스가 없다.
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killProcess(pid: number): void {
  try {
    process.kill(pid);
  } catch {
    // 이미 끝났다.
  }
}

/** 로그에서 주소를 찾는다. 주소는 연결이 붙기 전에 먼저 찍히므로 등록됐다는 줄까지 있어야 한다. */
function readReadyUrl(logFile: string): string | null {
  try {
    const text = fs.readFileSync(logFile, 'utf8');
    return TUNNEL_READY_PATTERN.test(text) ? text.match(TUNNEL_URL_PATTERN)?.[0] ?? null : null;
  } catch {
    return null;
  }
}

export function createShareTunnelService(dependencies: Partial<ShareTunnelDependencies> = {}) {
  const appRoot = findApplicationRoot(getModuleDirectory(import.meta.url));
  const {
    command = process.env.CLOUDFLARED_PATH || 'cloudflared',
    stateDirectory = path.join(appRoot, '.run'),
    logDirectory = path.join(appRoot, 'logs'),
    waitForDns = defaultWaitForDns,
    startTimeoutMs = 45_000,
    startPollMs = 300,
    alivePollMs = 5_000,
  } = dependencies;

  // 지금 터널. 끄거나 새로 띄우면 바뀌므로, 늦게 온 결과가 제 것인지 이것으로 가린다.
  let current: { record: TunnelRecord; stateFile: string; timer?: NodeJS.Timeout } | null = null;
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

  // 포트마다 따로 둔다. 같은 폴더에서 다른 포트로 띄운 서버가 이 터널을 건드리지 않는다.
  const filesFor = (target: string) => {
    const { port, protocol } = new URL(target);
    const name = `tunnel-${port || (protocol === 'https:' ? '443' : '80')}`;
    return { stateFile: path.join(stateDirectory, `${name}.json`), logFile: path.join(logDirectory, `${name}.log`) };
  };

  const saveRecord = (stateFile: string, record: TunnelRecord) => {
    fs.writeFileSync(stateFile, `${JSON.stringify(record)}\n`);
  };

  /** 지금 터널을 잊는다. 프로세스를 끝낼지는 부르는 쪽이 정한다. */
  const forget = () => {
    if (!current) return;
    clearInterval(current.timer);
    fs.rmSync(current.stateFile, { force: true });
    current = null;
  };

  // 이어받은 터널은 자식 프로세스가 아니라 끝났다는 신호가 오지 않는다. 직접 살펴본다.
  const watchAlive = (tunnel: NonNullable<typeof current>) => {
    tunnel.timer = setInterval(() => {
      if (current !== tunnel || isAlive(tunnel.record.pid)) return;
      forget();
      setStatus({ state: 'error', url: null, error: 'Tunnel exited.' });
    }, alivePollMs);
    tunnel.timer.unref();
  };

  /**
   * 앞서 뜬 서버가 남긴 터널이 살아 있으면 이어받는다. 이을 수 없는 것(연결 대상이
   * 바뀌었거나 주소를 받기 전이었던 것)은 끝낸다.
   */
  const adopt = (target: string): boolean => {
    if (current) return status.state === 'on';
    const { stateFile, logFile } = filesFor(target);
    let record: TunnelRecord;
    try {
      record = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as TunnelRecord;
    } catch {
      return false; // 남긴 것이 없다.
    }
    const alive = Number.isInteger(record?.pid) && record.pid > 1 && isTunnelProcess(record);
    const url = alive && record.target === target ? record.url ?? readReadyUrl(logFile) : null;
    if (!url) {
      if (alive) killProcess(record.pid);
      fs.rmSync(stateFile, { force: true });
      return false;
    }
    current = { record: { ...record, url }, stateFile };
    saveRecord(stateFile, current.record);
    watchAlive(current);
    setStatus({ state: 'on', url, error: null });
    return true;
  };

  const spawnTunnel = (target: string, logFile: string): ChildProcess => {
    const args = ['tunnel', '--no-autoupdate', '--url', target];
    // 이 서버의 https 는 자체 인증서라 cloudflared 가 검증하면 붙지 못한다.
    if (target.startsWith('https:')) {
      args.push('--no-tls-verify');
    }
    fs.mkdirSync(stateDirectory, { recursive: true });
    fs.mkdirSync(logDirectory, { recursive: true });
    fs.rmSync(logFile, { force: true });
    // 출력을 파이프로 받으면 서버가 끝날 때 파이프가 끊겨 터널도 죽는다. 파일로 보낸다.
    const log = fs.openSync(logFile, 'a');
    try {
      const child = spawn(command, args, { detached: true, stdio: ['ignore', log, log] });
      child.unref();
      return child;
    } finally {
      fs.closeSync(log);
    }
  };

  return {
    getStatus(): ShareTunnelStatus {
      return status;
    },

    /** 외부 연결이 서버가 뜰 때 부른다. 새로 띄우지는 않는다. */
    adopt,

    /** 이미 켜져 있으면 그 주소를, 켜는 중이면 같은 결과를 기다린다. */
    start(target: string): Promise<ShareTunnelStatus> {
      if (status.state === 'on') {
        return Promise.resolve(status);
      }
      if (pending) {
        return pending;
      }
      if (adopt(target)) {
        return Promise.resolve(status);
      }

      setStatus({ state: 'starting', url: null, error: null });
      pending = new Promise<ShareTunnelStatus>((resolve) => {
        const { stateFile, logFile } = filesFor(target);
        let child: ChildProcess;
        try {
          child = spawnTunnel(target, logFile);
        } catch (error) {
          pending = null;
          setStatus({ state: 'error', url: null, error: error instanceof Error ? error.message : String(error) });
          resolve(status);
          return;
        }

        const tunnel: NonNullable<typeof current> = { record: { pid: child.pid ?? 0, target, url: null }, stateFile };
        current = tunnel;
        const startedAt = Date.now();

        const fail = (error: string) => {
          if (current !== tunnel) return; // 그 사이 꺼졌거나 다시 켜졌다.
          forget();
          pending = null;
          setStatus({ state: 'error', url: null, error });
          resolve(status);
        };

        child.on('error', (error: NodeJS.ErrnoException) => {
          fail(error.code === 'ENOENT'
            ? 'cloudflared is not installed. Install it with: brew install cloudflared'
            : error.message);
        });
        child.on('exit', (code) => fail(`Tunnel exited (code ${code ?? 'null'}).`));
        if (!child.pid) return; // 실행하지 못했다. 위의 error 가 온다.

        // 주소를 받기 전에 서버가 내려가도 다음 서버가 찾을 수 있게 바로 적는다.
        saveRecord(stateFile, tunnel.record);

        tunnel.timer = setInterval(() => {
          const url = readReadyUrl(logFile);
          if (!url) {
            if (Date.now() - startedAt >= startTimeoutMs) {
              killProcess(tunnel.record.pid);
              fail('Tunnel did not report a public URL in time.');
            }
            return;
          }
          clearInterval(tunnel.timer);
          tunnel.record.url = url;
          saveRecord(stateFile, tunnel.record);
          void waitForDns(url).then(() => {
            if (current !== tunnel) return;
            pending = null;
            watchAlive(tunnel);
            setStatus({ state: 'on', url, error: null });
            resolve(status);
          });
        }, startPollMs);
      });
      return pending;
    },

    stop(): ShareTunnelStatus {
      const pid = current?.record.pid;
      forget();
      pending = null;
      setStatus({ state: 'off', url: null, error: null });
      if (pid) killProcess(pid);
      return status;
    },

    /** 상태가 바뀔 때마다 부른다. 돌려준 함수를 부르면 그만 듣는다. */
    subscribe(listener: (next: ShareTunnelStatus) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const shareTunnelService = createShareTunnelService();
