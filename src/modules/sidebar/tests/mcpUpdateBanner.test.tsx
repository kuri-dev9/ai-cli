import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { McpUpdateBanner } from '@/modules/sidebar/McpUpdateBanner';
import { api } from '@/shared/api';
import type { ManagedMcpServer } from '@/shared/types';
import { resetUserPreferences } from '@/shared/userSettings';

const t = ((key: string, options?: { name?: string }) => (options?.name ? `${key} ${options.name}` : key)) as unknown as TFunction;

const server = (overrides: Partial<ManagedMcpServer> = {}): ManagedMcpServer => ({
  id: 'http://127.0.0.1:20006', name: 'eumforge', version: '0.1.0', latest: '0.2.0', adminUrl: null, pages: [],
  actions: ['update', 'restart'], state: 'idle', restartRequired: false, ...overrides,
});

const renderWith = async (servers: ManagedMcpServer[]) => {
  vi.spyOn(api.providers, 'managedMcpServers').mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { servers } })));
  await act(async () => { render(<McpUpdateBanner t={t} />); });
};

beforeEach(() => resetUserPreferences());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('새 버전을 알리고 누르면 그 서버를 업데이트한다', async () => {
  const run = vi.spyOn(api.providers, 'runManagedMcpAction').mockImplementation(async () => new Response('{"success":true}', { status: 202 }));
  await renderWith([server()]);
  assert.ok(screen.getByText('version.agentSdk.available eumforge 0.2.0'));
  await act(async () => { fireEvent.click(screen.getByText('version.agentSdk.install')); });
  assert.deepEqual(run.mock.calls, [['http://127.0.0.1:20006', 'update']]);
});

test('건너뛴 버전은 사라진다', async () => {
  await renderWith([server()]);
  await act(async () => { fireEvent.click(screen.getByText('version.agentSdk.skip')); });
  assert.equal(screen.queryByRole('status'), null);
});

test('업데이트가 끝나면 재시작을 권하고, 알릴 것이 없으면 비어 있다', async () => {
  await renderWith([server({ latest: null, restartRequired: true }), server({ id: 'b', name: 'cineforge', latest: null })]);
  assert.equal(screen.getAllByRole('status').length, 1);
  assert.ok(screen.getByText('version.mcp.restart'));
});
