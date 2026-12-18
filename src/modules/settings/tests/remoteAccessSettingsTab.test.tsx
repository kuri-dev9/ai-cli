import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import RemoteAccessSettingsTab from '@/modules/settings/tabs/RemoteAccessSettingsTab';
import type { RemoteAccessState } from '@/shared/types';

const { state, start, stop, updateSettings, testNotify } = vi.hoisted(() => ({
  state: vi.fn(), start: vi.fn(), stop: vi.fn(), updateSettings: vi.fn(), testNotify: vi.fn(),
}));
vi.mock('@/shared/api', async (load) => ({
  ...await load<object>(),
  api: { remoteAccess: { state, start, stop, updateSettings, testNotify } },
}));

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });

const OFF: RemoteAccessState = {
  enabled: false,
  notifyTelegram: true,
  telegramReady: true,
  tunnel: { state: 'off', url: null, error: null },
  retryAt: null,
};
const ON: RemoteAccessState = { ...OFF, enabled: true, tunnel: { state: 'on', url: 'https://abc.trycloudflare.com', error: null } };

beforeEach(() => {
  state.mockImplementation(async () => json(OFF));
  start.mockImplementation(async () => json(ON));
  stop.mockImplementation(async () => json(OFF));
  updateSettings.mockImplementation(async () => json({ ...OFF, notifyTelegram: false }));
  testNotify.mockImplementation(async () => json({ sent: true }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('켜면 터널 주소를 보여 주고, 끄면 주소가 사라진다', async () => {
  render(<RemoteAccessSettingsTab />);
  const toggle = await screen.findByRole('switch', { name: '외부에서 접속 허용' });
  await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));

  fireEvent.click(toggle);
  expect(await screen.findByText('https://abc.trycloudflare.com')).toBeTruthy();
  expect(start).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('switch', { name: '외부에서 접속 허용' }));
  await waitFor(() => expect(screen.queryByText('https://abc.trycloudflare.com')).toBeNull());
  expect(stop).toHaveBeenCalledTimes(1);
});

test('텔레그램 알림을 끄고, 시험 알림을 보낼 수 있다', async () => {
  render(<RemoteAccessSettingsTab />);
  const notify = await screen.findByRole('switch', { name: '주소가 바뀌면 텔레그램으로 알리기' });
  await waitFor(() => expect((notify as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(notify);
  await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ notifyTelegram: false }));

  fireEvent.click(screen.getByRole('button', { name: '보내기' }));
  expect(await screen.findByText('보냈습니다. 텔레그램을 확인하세요.')).toBeTruthy();
});

test('텔레그램 봇이 없으면 알림을 보낼 수 없다고 알려 준다', async () => {
  state.mockImplementation(async () => json({ ...OFF, telegramReady: false }));
  render(<RemoteAccessSettingsTab />);
  expect(await screen.findByText(/텔레그램 봇이 연결돼 있지 않아/)).toBeTruthy();
});
