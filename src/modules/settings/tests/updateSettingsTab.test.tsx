import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import UpdateSettingsTab from '@/modules/settings/tabs/UpdateSettingsTab';
import { APP_VERSION } from '@/shared/constants';
import { readUserPreference, writeUserPreference } from '@/shared/userSettings';
import type { AppUpdateStatus } from '@/shared/types';

const { updateStatus, update, restart } = vi.hoisted(() => ({
  updateStatus: vi.fn(), update: vi.fn(), restart: vi.fn(),
}));
vi.mock('@/shared/api', async (load) => ({
  ...await load<object>(),
  api: { system: { updateStatus, update, restart } },
}));

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

const NEWER: AppUpdateStatus = {
  supported: true,
  installedVersion: APP_VERSION,
  latestVersion: '99.0.0',
  updateAvailable: true,
  behindCount: 4,
  changes: [{ hash: 'abc1234', subject: 'feat: 설정에 업데이트 탭을 둔다', date: '2026-12-18T09:00:00+09:00', details: ['건너뛰기를 둔다'] }],
  checkedAt: '2026-12-18T09:10:00.000Z',
  error: null,
};

beforeEach(() => {
  writeUserPreference('skippedAppVersion', '');
  vi.stubGlobal('fetch', vi.fn(async () => json({ version: APP_VERSION, serverRestart: { available: true, status: 'idle' } })));
  updateStatus.mockImplementation(async () => json(NEWER));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test('지금 버전과 저장소 버전을 보여 주고, 새 버전이면 바뀐 내용과 함께 업데이트를 권한다', async () => {
  render(<UpdateSettingsTab />);

  expect(await screen.findByText('새 버전 v99.0.0이 있습니다. 업데이트를 권합니다.')).toBeTruthy();
  expect(screen.getByText('99.0.0')).toBeTruthy();
  expect(screen.getAllByText(APP_VERSION).length).toBeGreaterThanOrEqual(2);
  expect(screen.getByText('feat: 설정에 업데이트 탭을 둔다')).toBeTruthy();
  expect(screen.getByText('건너뛰기를 둔다')).toBeTruthy();
});

test('이 버전 건너뛰기는 설정에 남고, 다시 알리기로 되돌린다', async () => {
  render(<UpdateSettingsTab />);
  fireEvent.click(await screen.findByRole('button', { name: '이 버전 건너뛰기' }));

  expect(await screen.findByText('v99.0.0은 건너뛰었습니다.')).toBeTruthy();
  expect(readUserPreference('skippedAppVersion', '')).toBe('99.0.0');
  expect(screen.queryByRole('button', { name: '지금 업데이트' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '다시 알리기' }));
  expect(await screen.findByText('새 버전 v99.0.0이 있습니다. 업데이트를 권합니다.')).toBeTruthy();
  expect(readUserPreference('skippedAppVersion', '')).toBe('');
});

test('지금 업데이트는 업데이트를 받고 서버 재시작을 이어서 권한다', async () => {
  update.mockImplementation(async () => json({ success: true, output: 'Already up to date.' }));
  restart.mockImplementation(async () => json({ success: true }, 202));
  render(<UpdateSettingsTab />);

  fireEvent.click(await screen.findByRole('button', { name: '지금 업데이트' }));
  expect(await screen.findByText('업데이트를 받았습니다. 서버를 재시작하면 적용됩니다.')).toBeTruthy();
  expect(updateStatus).toHaveBeenLastCalledWith(true);

  fireEvent.click(screen.getByRole('button', { name: '서버 재시작' }));
  await waitFor(() => expect(restart).toHaveBeenCalled());
  expect(await screen.findByText('서버를 재시작하는 중입니다. 다시 뜨면 화면을 새로고침합니다.')).toBeTruthy();
});

test('같은 버전이면 최신이라고만 알린다', async () => {
  updateStatus.mockImplementation(async () => json({ ...NEWER, latestVersion: APP_VERSION, updateAvailable: false, changes: [] }));
  render(<UpdateSettingsTab />);

  expect(await screen.findByText('최신 버전을 쓰고 있습니다.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '지금 업데이트' })).toBeNull();
});
