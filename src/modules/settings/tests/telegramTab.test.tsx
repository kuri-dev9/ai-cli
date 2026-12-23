import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import TelegramTab from '@/modules/settings/tabs/TelegramTab';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const MASKED = '123456:••••••••';
const BASE = {
  enabled: true,
  botToken: '',
  hasToken: false,
  allowedChatIds: [] as number[],
  fromEnvironment: false,
  running: false,
  botUsername: null as string | null,
  permissionMode: 'ask',
  notifyOnCompletion: false,
};
let current = { ...BASE };

const { telegram } = vi.hoisted(() => ({
  telegram: {
    settings: vi.fn(),
    saveSettings: vi.fn(),
    saveToken: vi.fn(),
    startPairing: vi.fn(),
    pairingStatus: vi.fn(),
    cancelPairing: vi.fn(),
    discoverChats: vi.fn(),
  },
}));
vi.mock('@/shared/api', async (load) => ({
  ...await load<object>(),
  api: {
    telegram,
    user: { preferences: async () => json({ preferences: {} }), savePreferences: async () => json({}) },
  },
}));

beforeEach(() => {
  current = { ...BASE };
  telegram.settings.mockImplementation(async () => json(current));
  telegram.saveSettings.mockImplementation(async (updates: Record<string, unknown>) => {
    current = { ...current, ...updates } as typeof current;
    return json(current);
  });
  telegram.startPairing.mockImplementation(async () => json({
    state: 'waiting', link: 'https://t.me/mini_bot?start=CODE', expiresAt: Date.now() + 600_000, chat: null,
  }));
  telegram.pairingStatus.mockImplementation(async () => json({
    state: 'waiting', link: 'https://t.me/mini_bot?start=CODE', expiresAt: Date.now() + 600_000, chat: null,
  }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('토큰을 넣으면 확인하고 저장한 뒤, 바로 텔레그램에서 열 링크를 보여 준다', async () => {
  telegram.saveToken.mockImplementation(async () => {
    current = { ...current, hasToken: true, botToken: MASKED, botUsername: 'mini_bot' };
    return json({ ok: true, botUsername: 'mini_bot', settings: current });
  });
  render(<TelegramTab />);

  fireEvent.change(await screen.findByLabelText('봇 토큰'), { target: { value: '123456:real-token' } });
  fireEvent.click(screen.getByRole('button', { name: '확인하고 저장' }));

  expect(await screen.findByRole('button', { name: '텔레그램에서 열기' })).toBeTruthy();
  expect(telegram.saveToken).toHaveBeenCalledWith('123456:real-token');
  expect(telegram.startPairing).toHaveBeenCalledTimes(1);
  expect(screen.getByText('@mini_bot 확인됨')).toBeTruthy();
  // 저장된 토큰은 입력칸에 채우지 않는다.
  expect((screen.getByLabelText('봇 토큰') as HTMLInputElement).value).toBe('');
});

test('틀린 토큰은 저장하지 않고 알려 준다', async () => {
  telegram.saveToken.mockImplementation(async () => json({ ok: false, error: 'Unauthorized' }));
  render(<TelegramTab />);

  fireEvent.change(await screen.findByLabelText('봇 토큰'), { target: { value: 'wrong' } });
  fireEvent.click(screen.getByRole('button', { name: '확인하고 저장' }));

  expect(await screen.findByText('Unauthorized')).toBeTruthy();
  expect(telegram.startPairing).not.toHaveBeenCalled();
});

test('텔레그램에서 시작을 누르면 연결됐다고 보여 주고 설정을 다시 읽는다', async () => {
  current = { ...BASE, hasToken: true, botToken: MASKED, botUsername: 'mini_bot' };
  telegram.pairingStatus.mockImplementation(async () => {
    current = { ...current, allowedChatIds: [42], running: true };
    return json({ state: 'paired', link: null, expiresAt: null, chat: { id: 42, name: '쿠리' } });
  });
  render(<TelegramTab />);

  fireEvent.click(await screen.findByRole('button', { name: '텔레그램과 연결하기' }));
  await screen.findByRole('button', { name: '텔레그램에서 열기' });

  expect(await screen.findByText(/쿠리 대화가 연결됐습니다/, undefined, { timeout: 4000 })).toBeTruthy();
  expect(await screen.findByText('연결됨 · 대화 1개')).toBeTruthy();
});

test('알림·권한·연결된 대화 빼기는 누르는 즉시 저장한다', async () => {
  current = { ...BASE, hasToken: true, botToken: MASKED, botUsername: 'mini_bot', allowedChatIds: [42, 7], running: true };
  render(<TelegramTab />);

  fireEvent.click(await screen.findByRole('switch', { name: '완료 알림' }));
  await waitFor(() => expect(telegram.saveSettings).toHaveBeenCalledWith({ notifyOnCompletion: true }));

  fireEvent.click(screen.getByRole('radio', { name: /읽기만 허용/ }));
  await waitFor(() => expect(telegram.saveSettings).toHaveBeenCalledWith({ permissionMode: 'read' }));

  fireEvent.click(screen.getByRole('button', { name: 'chat id 7 삭제' }));
  await waitFor(() => expect(telegram.saveSettings).toHaveBeenCalledWith({ allowedChatIds: [42] }));
});

test('고급에서 찾은 대화를 누르면 연결 목록에 넣고 켠다', async () => {
  current = { ...BASE, hasToken: true, botToken: MASKED, botUsername: 'mini_bot', enabled: false };
  telegram.discoverChats.mockImplementation(async () => json({
    chats: [{ chatId: 99, name: '쿠리', username: null, isGroup: false, lastText: 'hi' }],
    bridgeRunning: false,
  }));
  render(<TelegramTab />);

  fireEvent.click(await screen.findByRole('button', { name: '내 chat id 찾기' }));
  fireEvent.click(await screen.findByRole('button', { name: 'chat id 99 추가' }));
  await waitFor(() => expect(telegram.saveSettings).toHaveBeenCalledWith({ allowedChatIds: [99], enabled: true }));
});
