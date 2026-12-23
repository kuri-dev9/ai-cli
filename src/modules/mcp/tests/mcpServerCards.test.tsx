import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import McpServers from '@/modules/mcp/McpServers';
import { api } from '@/shared/api';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<object>(), useTranslation: () => ({ t }) };
});

const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
const MANAGED = {
  id: 'http://127.0.0.1:20006', name: 'eumforge', description: '서버가 알려 준 설명', version: '0.1.0', latest: null,
  adminUrl: 'http://127.0.0.1:20006/ui/',
  pages: [{ label: null, url: '/mcp-page/abc123abc123/ui/' }, { label: 'AI 그림', url: '/mcp-page/def456def456/' }], actions: ['restart'], state: 'idle', restartRequired: false,
};

const renderCards = async () => {
  await act(async () => { render(<McpServers selectedProvider="claude" currentProjects={[]} />); });
  await screen.findByText('eumforge');
};

beforeEach(() => {
  resetUserPreferences();
  vi.spyOn(api.providers, 'managedMcpServers').mockImplementation(async () => json({ servers: [MANAGED] }));
  vi.spyOn(api.providers, 'mcpServers').mockImplementation(async () => json({
    provider: 'claude', scope: 'user', servers: [
      { provider: 'claude', name: 'eumforge', scope: 'user', transport: 'http', url: 'http://127.0.0.1:20006/mcp' },
      { provider: 'claude', name: 'plain', scope: 'user', transport: 'stdio', command: 'x' },
    ],
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('재시작과 관리 화면은 관리되는 서버의 카드에만 아이콘으로 나온다', async () => {
  const run = vi.spyOn(api.providers, 'runManagedMcpAction').mockImplementation(async () => new Response('{"success":true}', { status: 202 }));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  await renderCards();
  assert.equal(screen.getByTitle('mcpManage.open').getAttribute('href'), '/mcp-page/abc123abc123/ui/');
  assert.equal(screen.getByTitle('AI 그림').getAttribute('href'), '/mcp-page/def456def456/');
  // 추가 페이지(지구본)가 관리 화면 단추보다 앞에 온다.
  const links = [...document.querySelectorAll('a[href^="/mcp-page/"]')].map((link) => link.getAttribute('title'));
  assert.deepEqual(links, ['AI 그림', 'mcpManage.open']);
  assert.equal(screen.getByTitle('AI 그림').textContent, '');
  assert.equal(screen.getAllByTitle('mcpServers.actions.edit').length, 2);
  await act(async () => { fireEvent.click(screen.getByTitle('mcpManage.restart')); });
  assert.deepEqual(run.mock.calls, [[MANAGED.id, 'restart']]);
});

test('거절된 이유를 카드에 보인다', async () => {
  vi.spyOn(api.providers, 'runManagedMcpAction').mockRejectedValue(new Error('작업 중입니다'));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  await renderCards();
  await act(async () => { fireEvent.click(screen.getByTitle('mcpManage.restart')); });
  assert.ok(screen.getByText('작업 중입니다'));
});

test('사용자가 적은 설명이 서버가 알려 준 설명보다 먼저 보인다', async () => {
  await renderCards();
  assert.ok(screen.getByText('서버가 알려 준 설명'));
  act(() => writeUserPreference('mcpDescriptions', { eumforge: '내가 적은 설명' }));
  assert.ok(screen.getByText('내가 적은 설명'));
  assert.equal(screen.queryByText('서버가 알려 준 설명'), null);
});

test('편집 창에서 설명을 적으면 저장되고, 비우면 지워진다', async () => {
  const save = vi.spyOn(api.providers, 'saveMcpServer').mockImplementation(async () => json({}));
  await renderCards();
  for (const [text, expected] of [['접속용 서버', { eumforge: '접속용 서버' }], ['', {}]] as const) {
    fireEvent.click(screen.getAllByTitle('mcpServers.actions.edit')[0]);
    fireEvent.change(screen.getByLabelText('mcpForm.fields.description'), { target: { value: text } });
    await act(async () => { fireEvent.submit(document.querySelector('form')!); });
    assert.deepEqual(readUserPreference('mcpDescriptions', null), expected);
  }
  assert.equal(JSON.stringify(save.mock.calls).includes('접속용'), false, 'CLI 설정에는 적지 않는다');
});
