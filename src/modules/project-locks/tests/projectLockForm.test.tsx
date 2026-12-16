import assert from 'node:assert/strict';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { test, vi } from 'vitest';

import '@/modules/i18n';
import { ProjectLockForm } from '@/modules/project-locks';
import { closedSessionLockKey, refreshProjectLocks } from '@/shared/projectLocks';

const server = vi.hoisted(() => ({ get: vi.fn(), setPassword: vi.fn(), lock: vi.fn(), unlock: vi.fn(), relock: vi.fn() }));
vi.mock('@/shared/api', async (load) => ({ ...await load<object>(), api: { projectLocks: server } }));

const KEY = 'project:p1';
const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 403, json: async () => body });
const state = (isUnlocked?: boolean) => (
  reply({ locks: isUnlocked === undefined ? [] : [{ key: KEY, isUnlocked }] })
);

async function open(current: ReturnType<typeof state>) {
  Object.values(server).forEach((mock) => mock.mockReset());
  server.get.mockResolvedValue(current);
  await act(async () => { await refreshProjectLocks(); });
  const onDone = vi.fn();
  render(<ProjectLockForm lockKey={KEY} onDone={onDone} />);
  return onDone;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

test('잠글 때마다 그 잠금만의 비밀번호를 두 번 적는다', async () => {
  const onDone = await open(state());
  type('새 잠금 비밀번호', 'lock-pass');
  type('한 번 더 입력', 'lock-pas');
  assert.ok(screen.getByText('두 비밀번호가 다릅니다'));
  assert.equal((screen.getByRole('button', { name: '잠그기' }) as HTMLButtonElement).disabled, true);

  type('한 번 더 입력', 'lock-pass');
  server.lock.mockResolvedValue(state(true));
  press('잠그기');
  // 잠근 브라우저는 풀린 채로 남아 이어서 다시 잠글 수 있다.
  assert.ok(await screen.findByRole('button', { name: '다시 잠그기' }));
  assert.deepEqual(server.lock.mock.calls, [[KEY, 'lock-pass']]);
  assert.deepEqual(onDone.mock.calls, [['lock']]);
});

test('틀리면 까닭을 보이고 남으며, 맞으면 끝난다', async () => {
  const onDone = await open(state(false));
  type('잠금 비밀번호', 'x');
  server.unlock.mockResolvedValueOnce(reply({ error: { code: 'LOCK_PASSWORD_WRONG', message: 'raw' } }, false));
  press('풀기');
  assert.ok(await screen.findByText('잠금 비밀번호가 맞지 않습니다'));
  assert.equal(onDone.mock.calls.length, 0);

  type('잠금 비밀번호', 'lock-pass');
  server.unlock.mockResolvedValueOnce(state(true));
  press('풀기');
  await waitFor(() => assert.deepEqual(onDone.mock.calls, [['unlock']]));
  assert.deepEqual(server.unlock.mock.calls.at(-1), [KEY, 'lock-pass']);
});

test('풀린 것은 비밀번호 없이 다시 잠그고, 없애는 단추는 없다', async () => {
  const onDone = await open(state(true));
  assert.ok(!screen.queryByLabelText('잠금 비밀번호'));
  assert.deepEqual(screen.getAllByRole('button').map((button) => button.textContent), ['비밀번호 바꾸기', '다시 잠그기']);
  server.relock.mockResolvedValue(state(false));
  press('다시 잠그기');
  await waitFor(() => assert.deepEqual(onDone.mock.calls, [['unlocked']]));
});

test('비밀번호는 지금 것을 알아야 바꾼다', async () => {
  await open(state(true));
  press('비밀번호 바꾸기');
  type('잠금 비밀번호', 'lock-pass');
  type('새 잠금 비밀번호', 'next-pass');
  type('한 번 더 입력', 'next-pass');
  server.setPassword.mockResolvedValue(state(true));
  press('바꾸기');
  await waitFor(() => assert.deepEqual(server.setPassword.mock.calls, [[KEY, 'lock-pass', 'next-pass']]));
});

test('대화를 열 수 있는지는 목록보다 지금 잠금 현황을 따른다', async () => {
  const load = async (key: string, isUnlocked: boolean) => {
    server.get.mockResolvedValue(reply({ locks: [{ key, isUnlocked }] }));
    await refreshProjectLocks();
  };
  // 목록이 아직 옛것이라 표시가 없어도 잠긴 대화다.
  await load('session:s1', false);
  assert.equal(closedSessionLockKey({ id: 's1' }), 'session:s1');
  assert.equal(closedSessionLockKey({ id: 's2' }), null);
  // 방금 풀었으면 목록에 표시가 남아 있어도 연다.
  await load('session:s1', true);
  assert.equal(closedSessionLockKey({ id: 's1', lockKey: 'session:s1' }), null);
  // 잠긴 룸의 참가자.
  await load('session:host', false);
  assert.equal(closedSessionLockKey({ id: 'member', lockKey: 'session:host' }), 'session:host');
});
