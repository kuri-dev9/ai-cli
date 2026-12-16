import assert from 'node:assert/strict';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import ProjectLockDialog from '@/modules/sidebar/modals/ProjectLockDialog';
import { closeProjectLock, openProjectLock, refreshProjectLocks } from '@/shared/projectLocks';

const server = vi.hoisted(() => ({ get: vi.fn(), setPassword: vi.fn(), lock: vi.fn(), unlock: vi.fn(), relock: vi.fn(), remove: vi.fn() }));
vi.mock('@/shared/api', async (load) => ({ ...await load<object>(), api: { projectLocks: server } }));

const KEY = 'project:p1';
const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 403, json: async () => body });
const state = (hasPassword: boolean, isUnlocked?: boolean) => (
  reply({ hasPassword, locks: isUnlocked === undefined ? [] : [{ key: KEY, isUnlocked }] })
);

async function open(current: ReturnType<typeof state>) {
  Object.values(server).forEach((mock) => mock.mockReset());
  server.get.mockResolvedValue(current);
  await act(async () => { await refreshProjectLocks(); });
  render(<ProjectLockDialog />);
  act(() => openProjectLock({ key: KEY, name: '비밀 프로젝트' }));
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => act(() => closeProjectLock()));

test('처음 잠글 때는 비밀번호를 두 번 적어야 하고, 정한 뒤에 잠근다', async () => {
  await open(state(false));
  type('새 잠금 비밀번호', 'lock-pass');
  type('한 번 더 입력', 'lock-pas');
  assert.ok(screen.getByText('두 비밀번호가 다릅니다'));
  assert.equal((screen.getByRole('button', { name: '잠그기' }) as HTMLButtonElement).disabled, true);

  type('한 번 더 입력', 'lock-pass');
  server.setPassword.mockResolvedValue(state(true));
  server.lock.mockResolvedValue(state(true, false));
  press('잠그기');
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')));
  assert.deepEqual(server.setPassword.mock.calls, [['', 'lock-pass']]);
  assert.deepEqual(server.lock.mock.calls, [[KEY]]);
});

test('틀리면 까닭을 보이고 창이 남으며, 맞으면 닫힌다', async () => {
  await open(state(true, false));
  type('잠금 비밀번호', 'x');
  server.unlock.mockResolvedValueOnce(reply({ error: { code: 'LOCK_PASSWORD_WRONG', message: 'raw' } }, false));
  press('풀기');
  assert.ok(await screen.findByText('잠금 비밀번호가 맞지 않습니다'));

  type('잠금 비밀번호', 'lock-pass');
  server.unlock.mockResolvedValueOnce(state(true, true));
  press('풀기');
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')));
  assert.deepEqual(server.unlock.mock.calls.at(-1), [KEY, 'lock-pass']);
});

test('풀린 것은 비밀번호 없이 다시 잠그거나 잠금을 없앤다', async () => {
  await open(state(true, true));
  assert.ok(!screen.queryByLabelText('잠금 비밀번호'));
  assert.ok(screen.getByRole('button', { name: '잠금 없애기' }));
  server.relock.mockResolvedValue(state(true, false));
  press('다시 잠그기');
  await waitFor(() => assert.deepEqual(server.relock.mock.calls, [[KEY]]));
});
