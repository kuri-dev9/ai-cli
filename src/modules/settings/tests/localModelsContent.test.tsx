import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import LocalModelsContent from '@/modules/settings/tabs/agents-settings/sections/content/LocalModelsContent';
import { CLAUDE_ACCOUNTS_CHANGED_EVENT } from '@/shared/sessionEvents';

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
const fail = (code: string) => new Response(JSON.stringify({ success: false, error: { code, message: code } }), { status: 400 });

const { findModels, connect, accounts, update } = vi.hoisted(() => ({ findModels: vi.fn(), connect: vi.fn(), accounts: vi.fn(), update: vi.fn() }));
vi.mock('@/shared/api', async (load) => ({
  ...await load<object>(),
  api: { providers: { claudeLocalModels: findModels, connectClaudeLocalModel: connect, claudeAccounts: accounts, updateClaudeAccount: update } },
}));

beforeEach(() => {
  accounts.mockImplementation(async () => ok([
    { id: 'me', label: '내 계정', configDir: null, local: null },
    { id: 'l1', label: 'oMLX · qwen', configDir: '/h/omlx-qwen', local: { name: 'Qwen', server: 'omlx', baseUrl: 'http://127.0.0.1:8000', model: 'qwen', contextWindow: 131072 } },
  ]));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test('연결한 로컬 모델만 보여 주고, oMLX 를 기본으로 찾아 고른 모델을 연결한다', async () => {
  findModels.mockImplementation(async () => ok({ models: [{ id: 'coder', contextWindow: 262144 }] }));
  connect.mockImplementation(async () => ok({ id: 'l2' }));
  const changed = vi.fn();
  window.addEventListener(CLAUDE_ACCOUNTS_CHANGED_EVENT, changed);

  render(<LocalModelsContent />);
  expect(await screen.findByText('oMLX · http://127.0.0.1:8000 · 128K')).toBeTruthy();
  expect(screen.queryByText('내 계정')).toBeNull();
  expect(findModels).toHaveBeenCalledWith({ server: 'omlx', baseUrl: 'http://127.0.0.1:8000', apiKey: '' });

  await screen.findByText('coder (256K)');
  fireEvent.click(screen.getByRole('button', { name: '연결' }));
  await waitFor(() => expect(changed).toHaveBeenCalled());
  expect(connect).toHaveBeenCalledWith({
    server: 'omlx', baseUrl: 'http://127.0.0.1:8000', apiKey: '', model: 'coder', contextWindow: 262144,
  });
  window.removeEventListener(CLAUDE_ACCOUNTS_CHANGED_EVENT, changed);
});

test('키가 필요하면 알려 주고, 키를 넣어 다시 찾는다', async () => {
  findModels.mockImplementation(async ({ apiKey }) => (
    apiKey ? ok({ models: [{ id: 'coder', contextWindow: null }] }) : fail('LOCAL_ENDPOINT_API_KEY_REQUIRED')
  ));
  render(<LocalModelsContent />);
  expect((await screen.findByRole('alert')).textContent).toContain('API 키가 없거나');
  fireEvent.change(screen.getByLabelText('API 키'), { target: { value: 'secret' } });
  fireEvent.click(screen.getByRole('button', { name: '모델 찾기' }));
  expect(await screen.findByText('coder')).toBeTruthy();
});

test('컨텍스트가 48K 보다 작은 모델은 연결하지 못하게 하고 까닭을 적는다', async () => {
  findModels.mockImplementation(async () => ok({ models: [{ id: 'small', contextWindow: 32768 }] }));
  render(<LocalModelsContent />);
  expect(await screen.findByText(/이 모델의 컨텍스트는 32K입니다/)).toBeTruthy();
  expect((screen.getByRole('button', { name: '연결' }) as HTMLButtonElement).disabled).toBe(true);
});

test('대화에 보일 이름을 바꾸고, 비우면 처음 이름으로 되돌린다', async () => {
  findModels.mockImplementation(async () => ok({ models: [] }));
  update.mockImplementation(async () => ok({ id: 'l1' }));
  render(<LocalModelsContent />);

  for (const [typed, label] of [['  코딩 담당 ', '코딩 담당'], ['', 'oMLX · qwen']]) {
    fireEvent.click(await screen.findByRole('button', { name: '이름 바꾸기: qwen' }));
    fireEvent.change(screen.getByLabelText('대화에 보일 이름'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith('l1', { label }));
    await waitFor(() => expect(screen.queryByLabelText('대화에 보일 이름')).toBeNull());
  }
});
