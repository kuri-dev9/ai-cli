import { randomBytes } from 'node:crypto';

import { createTelegramClient } from '@/modules/telegram-bridge/services/telegram-client.service.js';
import type { TelegramClient, TelegramMessage } from '@/modules/telegram-bridge/services/telegram-client.service.js';
import { readTelegramSettings, writeTelegramSettings } from '@/modules/telegram-bridge/services/telegram-settings.service.js';

/**
 * 버튼 한 번으로 내 텔레그램 대화를 연결한다.
 *
 * 예전에는 chat id 를 찾아 손으로 넣어야 했다. 이제 화면이 `t.me/<봇>?start=<코드>` 링크를
 * 주고, 사용자가 텔레그램에서 시작(START)을 누르면 봇에 `/start <코드>` 가 온다. 그 코드가
 * 지금 기다리는 코드와 같으면 그 대화를 허용 목록에 넣고 연결을 켠다.
 *
 * 코드는 한 번만, 10분 안에만 쓸 수 있다. 봇 이름은 검색으로 누구나 찾을 수 있으므로,
 * 코드를 모르는 사람이 말을 걸어서는 등록되지 않아야 한다.
 *
 * 연결이 이미 돌고 있으면 그쪽 폴링이 메시지를 받아 `claimTelegramPairing` 을 부른다.
 * 돌고 있지 않으면(처음 연결) 여기서 직접 텔레그램에 묻는다. 같은 토큰으로 두 곳이 동시에
 * 묻으면 텔레그램이 거절하므로, 둘 중 하나만 묻는다.
 */

export const TELEGRAM_PAIRING_TTL_MS = 10 * 60_000;

export type TelegramPairingStatus = {
  state: 'idle' | 'waiting' | 'paired' | 'expired';
  /** 텔레그램에서 열 링크. 기다리는 중에만 있다. */
  link: string | null;
  expiresAt: number | null;
  /** 방금 연결된 대화. */
  chat: { id: number; name: string | null } | null;
};

type Pairing = {
  code: string;
  link: string;
  expiresAt: number;
  state: 'waiting' | 'paired' | 'expired';
  chat: { id: number; name: string | null } | null;
  abort: AbortController;
};

type PairingDependencies = {
  readSettings: typeof readTelegramSettings;
  writeSettings: typeof writeTelegramSettings;
  createClient: (botToken: string) => Pick<TelegramClient, 'getUpdates' | 'sendMessage'>;
  now: () => number;
  createCode: () => string;
};

const defaultDependencies: PairingDependencies = {
  readSettings: readTelegramSettings,
  writeSettings: writeTelegramSettings,
  createClient: createTelegramClient,
  now: () => Date.now(),
  // 텔레그램 start 값은 영문·숫자·_- 만, 64자까지 받는다.
  createCode: () => randomBytes(12).toString('base64url'),
};

export const PAIRED_MESSAGE = '✅ ai-cli 와 연결됐습니다. /help 로 쓸 수 있는 명령을 볼 수 있습니다.';

export function createTelegramPairingService(overrides: Partial<PairingDependencies> = {}) {
  const deps = { ...defaultDependencies, ...overrides };
  let current: Pairing | null = null;
  // 연결이 끝나면 브리지를 다시 띄운다. 라우터가 넘겨 준다.
  let onPaired: (() => void) | null = null;

  const isExpired = (pairing: Pairing) => deps.now() >= pairing.expiresAt;

  /** 코드가 맞으면 그 대화를 허용 목록에 넣고 연결을 켠다. */
  const claim = (message: Pick<TelegramMessage, 'chatId' | 'text'> & { chatName?: string | null }): boolean => {
    const pairing = current;
    if (!pairing || pairing.state !== 'waiting') return false;
    const match = /^\/start(?:@\w+)?\s+(\S+)\s*$/.exec(message.text.trim());
    if (!match || match[1] !== pairing.code) return false;
    if (isExpired(pairing)) {
      pairing.state = 'expired';
      pairing.abort.abort();
      return false;
    }

    const settings = deps.readSettings();
    const allowedChatIds = settings.allowedChatIds.includes(message.chatId)
      ? settings.allowedChatIds
      : [...settings.allowedChatIds, message.chatId];
    deps.writeSettings({ allowedChatIds, enabled: true });
    pairing.state = 'paired';
    pairing.chat = { id: message.chatId, name: message.chatName ?? null };
    pairing.abort.abort();

    void deps.createClient(settings.botToken).sendMessage(message.chatId, PAIRED_MESSAGE).catch((error: unknown) => {
      console.error('[TelegramPairing] Failed to send the confirmation', error instanceof Error ? error.message : error);
    });
    onPaired?.();
    return true;
  };

  /** 연결이 꺼져 있을 때 직접 텔레그램에 묻는다. 코드가 오거나 시간이 지나면 멈춘다. */
  const pollUntilClaimed = async (pairing: Pairing, botToken: string) => {
    const client = deps.createClient(botToken);
    let offset = 0;
    while (current === pairing && pairing.state === 'waiting' && !pairing.abort.signal.aborted) {
      if (isExpired(pairing)) {
        pairing.state = 'expired';
        return;
      }
      try {
        const updates = await client.getUpdates(offset, pairing.abort.signal, 20);
        for (const update of updates) {
          offset = update.updateId + 1;
          if (update.message && claim(update.message)) return;
        }
      } catch (error) {
        if (pairing.abort.signal.aborted) return;
        console.warn('[TelegramPairing] getUpdates failed; retrying', error instanceof Error ? error.message : error);
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  };

  const status = (): TelegramPairingStatus => {
    if (!current) return { state: 'idle', link: null, expiresAt: null, chat: null };
    if (current.state === 'waiting' && isExpired(current)) {
      current.state = 'expired';
      current.abort.abort();
    }
    return {
      state: current.state,
      link: current.state === 'waiting' ? current.link : null,
      expiresAt: current.expiresAt,
      chat: current.chat,
    };
  };

  return {
    /**
     * 새 연결 코드를 만든다. 전에 기다리던 코드는 버린다.
     * `bridgeRunning` 이면 브리지가 메시지를 받아 `claim` 을 부르므로 여기서는 묻지 않는다.
     */
    start(options: { botUsername: string; bridgeRunning: boolean; onPaired: () => void }): TelegramPairingStatus {
      const { botToken } = deps.readSettings();
      if (!botToken) {
        throw new Error('No bot token');
      }
      current?.abort.abort();
      const code = deps.createCode();
      const pairing: Pairing = {
        code,
        link: `https://t.me/${options.botUsername}?start=${code}`,
        expiresAt: deps.now() + TELEGRAM_PAIRING_TTL_MS,
        state: 'waiting',
        chat: null,
        abort: new AbortController(),
      };
      current = pairing;
      onPaired = options.onPaired;
      if (!options.bridgeRunning) {
        void pollUntilClaimed(pairing, botToken);
      }
      return status();
    },

    status,

    cancel(): TelegramPairingStatus {
      current?.abort.abort();
      current = null;
      return status();
    },

    claim,
  };
}

export const telegramPairingService = createTelegramPairingService();

/** 브리지 폴링이 받은 메시지를 연결 코드와 맞춰 본다. 맞으면 true 이고, 그 메시지는 더 처리하지 않는다. */
export function claimTelegramPairing(message: Pick<TelegramMessage, 'chatId' | 'text'> & { chatName?: string | null }): boolean {
  return telegramPairingService.claim(message);
}
