import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createTelegramPairingService,
  PAIRED_MESSAGE,
  TELEGRAM_PAIRING_TTL_MS,
} from '@/modules/telegram-bridge/services/telegram-pairing.service.js';
import type { TelegramSettings } from '@/modules/telegram-bridge/services/telegram-settings.service.js';

function setup(initialChatIds: number[] = []) {
  let settings: TelegramSettings = {
    botToken: '123:abc',
    allowedChatIds: initialChatIds,
    enabled: false,
    fromEnvironment: false,
    botUsername: 'mini_bot',
    permissionMode: 'ask',
    notifyOnCompletion: false,
  };
  let now = 1_000;
  const sent: Array<[number, string]> = [];
  const service = createTelegramPairingService({
    readSettings: () => settings,
    writeSettings: (updates) => {
      settings = {
        ...settings,
        ...(updates.allowedChatIds ? { allowedChatIds: updates.allowedChatIds } : {}),
        ...(updates.enabled !== undefined ? { enabled: updates.enabled } : {}),
      };
      return settings;
    },
    createClient: () => ({
      // 브리지가 돌고 있는 경우만 본다. 직접 묻는 길은 쓰지 않는다.
      getUpdates: async () => [],
      sendMessage: async (chatId: number, text: string) => {
        sent.push([chatId, text]);
      },
    }),
    now: () => now,
    createCode: () => 'CODE123',
  });
  let restarted = 0;
  const start = () => service.start({ botUsername: 'mini_bot', bridgeRunning: true, onPaired: () => { restarted += 1; } });
  return {
    service,
    start,
    sent,
    readSettings: () => settings,
    advance: (ms: number) => { now += ms; },
    restarts: () => restarted,
  };
}

describe('telegram pairing', () => {
  it('gives a link that opens the bot with a one-time code', () => {
    const { start } = setup();
    const status = start();
    assert.equal(status.state, 'waiting');
    assert.equal(status.link, 'https://t.me/mini_bot?start=CODE123');
  });

  it('connects the chat that pressed START with the right code and turns the connection on', () => {
    const { service, start, sent, readSettings, restarts } = setup([5]);
    start();
    assert.equal(service.claim({ chatId: 42, text: '/start CODE123', chatName: '쿠리' }), true);

    assert.deepEqual(readSettings().allowedChatIds, [5, 42]);
    assert.equal(readSettings().enabled, true);
    assert.deepEqual(service.status().chat, { id: 42, name: '쿠리' });
    assert.equal(service.status().state, 'paired');
    assert.deepEqual(sent, [[42, PAIRED_MESSAGE]]);
    assert.equal(restarts(), 1);
  });

  it('ignores a wrong code, a plain /start, and a second use of the same code', () => {
    const { service, start, readSettings } = setup();
    start();
    assert.equal(service.claim({ chatId: 9, text: '/start WRONG' }), false);
    assert.equal(service.claim({ chatId: 9, text: '/start' }), false);
    assert.equal(service.claim({ chatId: 42, text: '/start CODE123' }), true);
    assert.equal(service.claim({ chatId: 77, text: '/start CODE123' }), false);
    assert.deepEqual(readSettings().allowedChatIds, [42]);
  });

  it('stops accepting the code after ten minutes', () => {
    const { service, start, advance, readSettings } = setup();
    start();
    advance(TELEGRAM_PAIRING_TTL_MS);
    assert.equal(service.claim({ chatId: 42, text: '/start CODE123' }), false);
    assert.equal(service.status().state, 'expired');
    assert.deepEqual(readSettings().allowedChatIds, []);
  });
});
