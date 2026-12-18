import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import LocalModelsContent from '@/modules/settings/tabs/agents-settings/sections/content/LocalModelsContent';
import { CLAUDE_ACCOUNTS_CHANGED_EVENT } from '@/shared/sessionEvents';

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
const fail = (code: string) => new Response(JSON.stringify({ success: false, error: { code, message: code } }), { status: 400 });

const { findModels, connect, accounts, update, instructions, saveInstructions } = vi.hoisted(() => ({
  findModels: vi.fn(), connect: vi.fn(), accounts: vi.fn(), update: vi.fn(), instructions: vi.fn(), saveInstructions: vi.fn(),
}));
vi.mock('@/shared/api', async (load) => ({
  ...await load<object>(),
  api: { providers: { claudeLocalModels: findModels, connectClaudeLocalModel: connect, claudeAccounts: accounts, updateClaudeAccount: update, localModelInstructions: instructions, saveLocalModelInstructions: saveInstructions } },
}));

beforeEach(() => {
  instructions.mockImplementation(async () => ok({ all: '한국어로 답한다.', omlx: '', ollama: '', l1: '테스트를 돌린다.' }));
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

  render(<LocalModelsContent category="omlx" />);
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
  render(<LocalModelsContent category="omlx" />);
  expect((await screen.findByRole('alert')).textContent).toContain('API 키가 없거나');
  fireEvent.change(screen.getByLabelText('API 키'), { target: { value: 'secret' } });
  fireEvent.click(screen.getByRole('button', { name: '모델 찾기' }));
  expect(await screen.findByText('coder')).toBeTruthy();
});

test('컨텍스트가 48K 보다 작은 모델은 연결하지 못하게 하고 까닭을 적는다', async () => {
  findModels.mockImplementation(async () => ok({ models: [{ id: 'small', contextWindow: 32768 }] }));
  render(<LocalModelsContent category="omlx" />);
  expect(await screen.findByText(/이 모델의 컨텍스트는 32K입니다/)).toBeTruthy();
  expect((screen.getByRole('button', { name: '연결' }) as HTMLButtonElement).disabled).toBe(true);
});

test('대화에 보일 이름을 바꾸고, 비우면 처음 이름으로 되돌린다', async () => {
  findModels.mockImplementation(async () => ok({ models: [] }));
  update.mockImplementation(async () => ok({ id: 'l1' }));
  render(<LocalModelsContent category="omlx" />);

  for (const [typed, label] of [['  코딩 담당 ', '코딩 담당'], ['', 'oMLX · qwen']]) {
    fireEvent.click(await screen.findByRole('button', { name: '이름 바꾸기: qwen' }));
    fireEvent.change(screen.getByLabelText('대화에 보일 이름'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith('l1', { label }));
    await waitFor(() => expect(screen.queryByLabelText('대화에 보일 이름')).toBeNull());
  }
});

test('서버 탭에는 그 서버로 연결한 모델만 보이고, 다른 서버를 찾는다', async () => {
  findModels.mockImplementation(async () => ok({ models: [] }));
  render(<LocalModelsContent category="ollama" />);
  expect(await screen.findByText('Ollama로 연결한 모델')).toBeTruthy();
  expect(screen.queryByText('Qwen')).toBeNull();
  expect(findModels).toHaveBeenCalledWith({ server: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiKey: '' });
});

test('llama.cpp 탭은 8080 번을 찾고, 컨텍스트 크기를 직접 고쳐 연결한다', async () => {
  findModels.mockImplementation(async () => ok({ models: [{ id: 'qwen4', contextWindow: null }] }));
  connect.mockImplementation(async () => ok({ id: 'l3' }));
  render(<LocalModelsContent category="llamacpp" />);

  expect(await screen.findByText('qwen4')).toBeTruthy();
  expect(findModels).toHaveBeenCalledWith({ server: 'llamacpp', baseUrl: 'http://127.0.0.1:8080', apiKey: '' });
  const connectButton = screen.getByRole('button', { name: '연결' }) as HTMLButtonElement;
  // 서버가 크기를 알려 주지 않았으면 넣기 전에는 연결하지 않는다.
  expect(connectButton.disabled).toBe(true);

  const size = screen.getByLabelText('컨텍스트 크기 (K)');
  fireEvent.change(size, { target: { value: '32' } });
  expect(screen.getByText(/이 모델의 컨텍스트는 32K입니다/)).toBeTruthy();
  expect(connectButton.disabled).toBe(true);

  fireEvent.change(size, { target: { value: '64' } });
  fireEvent.click(connectButton);
  await waitFor(() => expect(connect).toHaveBeenCalledWith({
    server: 'llamacpp', baseUrl: 'http://127.0.0.1:8080', apiKey: '', model: 'qwen4', contextWindow: 65536,
  }));
});

test('연결한 모델 탭에서 모델마다 지침을 고쳐 저장한다', async () => {
  saveInstructions.mockImplementation(async ({ text }) => ok({ text }));
  render(<LocalModelsContent category="models" />);
  fireEvent.click(await screen.findByRole('button', { name: '이 모델의 지침: qwen' }));
  const editor = await screen.findByRole('textbox', { name: '이 모델의 지침' }) as HTMLTextAreaElement;
  await waitFor(() => expect(editor.value).toBe('테스트를 돌린다.'));
  fireEvent.change(editor, { target: { value: '테스트를 먼저 쓴다.' } });
  fireEvent.click(screen.getByRole('button', { name: '저장: 이 모델의 지침' }));
  expect(await screen.findByText('저장했습니다.')).toBeTruthy();
  expect(saveInstructions).toHaveBeenCalledWith({ scope: 'l1', text: '테스트를 먼저 쓴다.', previous: '테스트를 돌린다.' });
  expect(findModels).not.toHaveBeenCalled();
});

test('기본 지침 탭은 모든 로컬 모델의 지침을 고쳐 저장한다', async () => {
  saveInstructions.mockImplementation(async ({ text }) => ok({ text }));
  render(<LocalModelsContent category="instructions" />);

  const editor = await screen.findByRole('textbox', { name: '기본 지침' }) as HTMLTextAreaElement;
  await waitFor(() => expect(editor.value).toBe('한국어로 답한다.'));
  fireEvent.change(editor, { target: { value: '한자를 쓰지 않는다.' } });

  fireEvent.click(screen.getByRole('button', { name: '저장: 기본 지침' }));
  expect(await screen.findByText('저장했습니다.')).toBeTruthy();
  expect(saveInstructions).toHaveBeenCalledWith({ scope: 'all', text: '한자를 쓰지 않는다.', previous: '한국어로 답한다.' });
});

test('그사이 지침이 바뀌었으면 덮어쓰지 않고 알리고, 다시 저장하면 바꾼다', async () => {
  render(<LocalModelsContent category="instructions" />);
  const editor = await screen.findByRole('textbox', { name: '기본 지침' }) as HTMLTextAreaElement;
  await waitFor(() => expect(editor.value).toBe('한국어로 답한다.'));
  fireEvent.change(editor, { target: { value: '내가 쓴 글' } });

  saveInstructions.mockImplementationOnce(async () => new Response('{}', { status: 409 }));
  instructions.mockImplementation(async () => ok({ all: '모델이 고친 글', omlx: '', ollama: '', l1: '' }));
  fireEvent.click(screen.getByRole('button', { name: '저장: 기본 지침' }));
  expect(await screen.findByText(/그사이 다른 곳에서/)).toBeTruthy();
  expect(editor.value).toBe('내가 쓴 글');

  saveInstructions.mockImplementation(async ({ text }) => ok({ text }));
  fireEvent.click(screen.getByRole('button', { name: '저장: 기본 지침' }));
  await waitFor(() => expect(saveInstructions).toHaveBeenLastCalledWith({ scope: 'all', text: '내가 쓴 글', previous: '모델이 고친 글' }));
});
