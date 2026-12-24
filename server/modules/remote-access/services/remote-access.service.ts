import { appConfigDb } from '@/modules/database/index.js';
import { shareTunnelService } from '@/modules/session-share/index.js';
import type { ShareTunnelStatus } from '@/modules/session-share/index.js';
import { isTelegramBridgeRunning, sendTelegramNotice } from '@/modules/telegram-bridge/index.js';
import type { RemoteAccessState } from '@/shared/types.js';

/**
 * ai-cli 전체를 바깥에서 열 수 있게 cloudflared 임시 터널을 켜 둔다.
 *
 * 세션 공유와 같은 터널을 쓴다 — 그 터널도 원래 서버 전체로 이어지고, 로그인이 문을 지킨다.
 * 터널은 서버와 따로 살아서, 서버를 다시 띄우면 돌던 것을 이어받아 주소가 그대로다.
 * 켜 두기로 했는데 터널이 없으면(재부팅 등) 새로 열고, 끊기면 조금 기다렸다 다시 연다.
 * 그때는 주소가 바뀌므로 새 주소를 텔레그램 봇으로 알린다.
 */

const ENABLED_KEY = 'remoteAccess.enabled';
const NOTIFY_KEY = 'remoteAccess.notifyTelegram';
const LAST_URL_KEY = 'remoteAccess.lastUrl';

/** 끊긴 뒤 다시 열기까지 기다리는 시간. 계속 실패하면 점점 늘린다. */
export const REMOTE_ACCESS_RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 120_000, 300_000];

type TunnelPort = {
  getStatus(): ShareTunnelStatus;
  adopt(target: string): boolean;
  start(target: string): Promise<ShareTunnelStatus>;
  stop(): ShareTunnelStatus;
  subscribe(listener: (next: ShareTunnelStatus) => void): () => void;
};

type RemoteAccessDependencies = {
  tunnel: TunnelPort;
  readConfig: (key: string) => string | null;
  writeConfig: (key: string, value: string) => void;
  isTelegramReady: () => boolean;
  sendNotice: (text: string) => Promise<boolean>;
  now: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

const defaultDependencies: RemoteAccessDependencies = {
  tunnel: shareTunnelService,
  readConfig: (key) => appConfigDb.get(key),
  writeConfig: (key, value) => appConfigDb.set(key, value),
  isTelegramReady: isTelegramBridgeRunning,
  sendNotice: sendTelegramNotice,
  now: () => Date.now(),
  setTimer: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    handle.unref?.();
    return handle;
  },
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function formatRemoteAccessNotice(url: string): string {
  return `🌐 ai-cli 외부 주소가 바뀌었습니다.\n${url}`;
}

export function createRemoteAccessService(overrides: Partial<RemoteAccessDependencies> = {}) {
  const deps = { ...defaultDependencies, ...overrides };
  let target: string | null = null;
  let retryHandle: unknown = null;
  let retryAt: number | null = null;
  let failures = 0;
  let unsubscribe: (() => void) | null = null;
  // 직접 끄는 중에는 'off' 를 "다른 곳(세션 공유)에서 껐다" 로 읽지 않는다.
  let stopping = false;

  const isEnabled = () => deps.readConfig(ENABLED_KEY) === 'true';
  const isNotifyOn = () => deps.readConfig(NOTIFY_KEY) !== 'false';

  const cancelRetry = () => {
    if (retryHandle !== null) {
      deps.clearTimer(retryHandle);
    }
    retryHandle = null;
    retryAt = null;
  };

  const open = () => {
    if (!target) return;
    cancelRetry();
    void deps.tunnel.start(target);
  };

  const scheduleRetry = () => {
    if (retryHandle !== null) return;
    const delay = REMOTE_ACCESS_RETRY_DELAYS_MS[Math.min(failures, REMOTE_ACCESS_RETRY_DELAYS_MS.length - 1)];
    failures += 1;
    retryAt = deps.now() + delay;
    retryHandle = deps.setTimer(() => {
      retryHandle = null;
      retryAt = null;
      if (isEnabled()) open();
    }, delay);
  };

  const onTunnelStatus = (next: ShareTunnelStatus) => {
    if (!isEnabled()) return;
    if (next.state === 'on' && next.url) {
      failures = 0;
      cancelRetry();
      if (deps.readConfig(LAST_URL_KEY) !== next.url) {
        deps.writeConfig(LAST_URL_KEY, next.url);
        if (isNotifyOn()) {
          void deps.sendNotice(formatRemoteAccessNotice(next.url)).catch((error: unknown) => {
            console.error('[RemoteAccess] Failed to send the new address', error);
          });
        }
      }
      return;
    }
    if (next.state === 'error') {
      scheduleRetry();
      return;
    }
    // 세션 공유 화면에서 같은 터널을 껐다. 켜 두기도 함께 끈다.
    if (next.state === 'off' && !stopping) {
      deps.writeConfig(ENABLED_KEY, 'false');
      cancelRetry();
    }
  };

  const getState = (): RemoteAccessState => {
    const tunnel = deps.tunnel.getStatus();
    return {
      enabled: isEnabled(),
      notifyTelegram: isNotifyOn(),
      telegramReady: deps.isTelegramReady(),
      tunnel: { state: tunnel.state, url: tunnel.url, error: tunnel.error },
      retryAt,
    };
  };

  return {
    /** 서버가 뜬 뒤 한 번 부른다. 돌던 터널을 이어받고, 없는데 켜 두기로 했으면 새로 연다. */
    initialize(serverTarget: string): void {
      target = serverTarget;
      unsubscribe?.();
      unsubscribe = deps.tunnel.subscribe(onTunnelStatus);
      // 세션 공유로만 켠 터널도 이어받는다. 화면에 꺼진 것으로 보이면 끌 방법이 없다.
      if (!deps.tunnel.adopt(serverTarget) && isEnabled()) open();
    },

    getState,

    /** 켜 둔다. 다음 서버 시작에도 다시 연다. 켜질 때까지 기다린다. */
    async enable(fallbackTarget: string): Promise<RemoteAccessState> {
      target ??= fallbackTarget;
      deps.writeConfig(ENABLED_KEY, 'true');
      failures = 0;
      cancelRetry();
      const status = deps.tunnel.getStatus();
      // 세션 공유로 이미 켜진 터널이면 그 주소를 그대로 쓰고, 알림만 맞춘다.
      if (status.state === 'on') {
        onTunnelStatus(status);
      } else {
        await deps.tunnel.start(target);
      }
      return getState();
    },

    disable(): RemoteAccessState {
      deps.writeConfig(ENABLED_KEY, 'false');
      cancelRetry();
      stopping = true;
      try {
        deps.tunnel.stop();
      } finally {
        stopping = false;
      }
      return getState();
    },

    setNotifyTelegram(value: boolean): RemoteAccessState {
      deps.writeConfig(NOTIFY_KEY, value ? 'true' : 'false');
      return getState();
    },

    /** 지금 주소를 텔레그램으로 한 번 보내 본다. 보낼 곳이 없으면 false. */
    async sendTest(): Promise<boolean> {
      const { url } = deps.tunnel.getStatus();
      return deps.sendNotice(url ? formatRemoteAccessNotice(url) : '🌐 ai-cli 외부 연결 알림 시험입니다. (지금은 터널이 꺼져 있습니다)');
    },
  };
}

export type RemoteAccessService = ReturnType<typeof createRemoteAccessService>;

export const remoteAccessService = createRemoteAccessService();
