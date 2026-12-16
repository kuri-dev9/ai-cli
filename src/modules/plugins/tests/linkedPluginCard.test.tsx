import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { PluginSettingsTab, PluginsProvider } from '@/modules/plugins';
import type { Plugin } from '@/shared/types';
import '@/modules/i18n';

const server = vi.hoisted(() => ({ list: vi.fn(), linkable: vi.fn(), install: vi.fn(), update: vi.fn(), uninstall: vi.fn(), toggle: vi.fn(), asset: vi.fn(), assetUrl: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { plugins: server } }));

const LINKED: Plugin = {
  name: 'miri', displayName: '미리보드', version: '1.0.0', description: '', author: '', icon: 'Puzzle', type: 'module', slot: 'tab',
  entry: 'index.js', server: null, permissions: [], enabled: true, serverRunning: false, dirName: 'miri', repoUrl: null, linkedPath: '/work/miri',
};
const reply = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => data, text: async () => '' });

beforeEach(() => {
  Object.values(server).forEach((mock) => mock.mockReset());
  server.list.mockResolvedValue(reply({ plugins: [LINKED] }));
  server.linkable.mockResolvedValue(reply({ plugins: [] }));
  server.asset.mockResolvedValue(reply({}, false));
  server.update.mockResolvedValue(reply({ success: true }));
  server.uninstall.mockResolvedValue(reply({ success: true }));
});

const renderTab = () => render(<PluginsProvider><PluginSettingsTab /></PluginsProvider>);

test('연결한 폴더는 경로를 보이고, git 원격이 없어도 다시 불러온다', async () => {
  renderTab();
  assert.ok(await screen.findByText('/work/miri'));
  fireEvent.click(screen.getByRole('button', { name: '고친 내용 다시 불러오기' }));
  await waitFor(() => assert.deepEqual(server.update.mock.calls, [['miri']]));
});

test('제거할 때 원본 폴더는 지우지 않는다고 묻고 연결만 끊는다', async () => {
  renderTab();
  await screen.findByText('/work/miri');
  fireEvent.click(screen.getByRole('button', { name: '플러그인 삭제' }));
  assert.ok(screen.getByText(/원본 폴더는 지우지 않습니다/));
  fireEvent.click(screen.getByRole('button', { name: '연결 끊기' }));
  await waitFor(() => assert.deepEqual(server.uninstall.mock.calls, [['miri']]));
});

test('서버가 객체로 보낸 오류도 글로 보인다', async () => {
  server.install.mockResolvedValue(reply({ success: false, error: { code: 'X', message: 'dist/index.js 파일이 없습니다' } }, false));
  renderTab();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '~/work/other' } });
  fireEvent.click(screen.getAllByRole('button', { name: '설치' })[0]);
  assert.ok(await screen.findByText('dist/index.js 파일이 없습니다'));
  assert.deepEqual(server.install.mock.calls, [['~/work/other']]);
});

test('찾은 플러그인은 경로를 적지 않고 단추로 연결한다', async () => {
  server.linkable.mockResolvedValue(reply({ plugins: [{ name: 'found', displayName: '찾은 것', description: '', path: '/work/found' }] }));
  server.install.mockResolvedValue(reply({ success: true }));
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: '연결 찾은 것' }));
  await waitFor(() => assert.deepEqual(server.install.mock.calls, [['/work/found']]));
  await waitFor(() => assert.ok(server.linkable.mock.calls.length >= 2));
});
