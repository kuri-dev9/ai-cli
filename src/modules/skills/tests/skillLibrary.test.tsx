import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { SkillLibrary } from '@/modules/skills';
import { SKILLS_CHANGED_EVENT } from '@/shared/constants';
import type { LibrarySkill } from '@/shared/types';
import { readUserPreference, resetUserPreferences } from '@/shared/userSettings';

const server = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), read: vi.fn(), update: vi.fn(), remove: vi.fn(), setEverywhere: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { skillLibrary: server } }));

const SKILLS: LibrarySkill[] = [
  { id: '/p/.claude/skills/forge', name: 'mcp-forge', description: 'MCP 만들기', origin: 'folder', folder: '/p', path: '/p/.claude/skills/forge/SKILL.md', editable: true, providers: ['claude', 'codex'], everywhere: { codex: 'link' } },
  { id: 'claude:pdf', name: 'pdf', description: 'PDF 다루기', origin: 'bundled', editable: false, providers: ['claude'], everywhere: { claude: 'source' } },
];

const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });

beforeEach(() => {
  resetUserPreferences();
  Object.values(server).forEach((mock) => mock.mockReset());
  server.list.mockResolvedValue(ok({ skills: SKILLS, folders: ['/p'], unavailable: [] }));
  server.read.mockResolvedValue(ok({ name: 'mcp-forge', description: 'MCP 만들기', body: '본문', files: ['a.py'] }));
  server.update.mockResolvedValue(ok({ id: '/p/.claude/skills/new-name' }));
  server.create.mockResolvedValue(ok({ ids: ['/x'] }));
  server.remove.mockResolvedValue(ok({ backupPath: '/b' }));
  server.setEverywhere.mockResolvedValue(ok({}));
});

const ownRow = async () => {
  const name = await screen.findByText('mcp-forge');
  return within(name.closest('li')!);
};

test('내 스킬은 바로, 딸려 온 스킬은 펼치거나 찾을 때 보이고 고치는 단추가 없다', async () => {
  render(<SkillLibrary />);
  await ownRow();
  assert.ok(!screen.queryByText('pdf'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'PDF' } });
  const bundled = within(screen.getByText('pdf').closest('li')!);
  assert.equal(bundled.queryAllByRole('button').length, 0);
  assert.ok(bundled.getByRole('switch'));
});

test('끄면 폴더 이름까지 두 CLI 모두에 저장하고, 이름을 바꿔도 꺼진 채로 남는다', async () => {
  const changed = vi.fn();
  window.addEventListener(SKILLS_CHANGED_EVENT, changed);
  render(<SkillLibrary />);
  fireEvent.click((await ownRow()).getByRole('switch'));
  assert.deepEqual(readUserPreference('disabledSkills', null), { claude: ['mcp-forge', 'forge'], codex: ['mcp-forge', 'forge'] });

  fireEvent.click((await ownRow()).getByRole('button', { name: /편집/ }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.change(await dialog.findByDisplayValue('mcp-forge'), { target: { value: 'new-name' } });
  fireEvent.click(dialog.getByRole('button', { name: '저장' }));
  await waitFor(() => assert.ok(!screen.queryByRole('dialog')));
  assert.deepEqual(server.update.mock.calls[0][0], { id: SKILLS[0].id, name: 'new-name', description: 'MCP 만들기', body: '본문', files: ['a.py'] });
  assert.deepEqual(readUserPreference('disabledSkills', null), { claude: ['new-name'], codex: ['new-name'] });
  assert.equal(changed.mock.calls.length, 1);
  window.removeEventListener(SKILLS_CHANGED_EVENT, changed);
});

test('새 스킬은 따옴표가 든 설명도 올바른 머리글로 보낸다', async () => {
  render(<SkillLibrary />);
  await ownRow();
  fireEvent.click(screen.getByRole('button', { name: '새 스킬' }));
  const dialog = within(await screen.findByRole('dialog'));
  const [name, description, body] = dialog.getAllByRole('textbox');
  fireEvent.change(name, { target: { value: 'note' } });
  assert.equal((dialog.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled, true);
  fireEvent.change(description, { target: { value: '언제: "메모"라고 할 때' } });
  fireEvent.change(body, { target: { value: '적는다' } });
  fireEvent.click(dialog.getByRole('button', { name: '저장' }));
  await waitFor(() => assert.equal(server.create.mock.calls.length, 1));
  assert.deepEqual(server.create.mock.calls[0][0], {
    entries: [{ content: '---\nname: "note"\ndescription: "언제: \\"메모\\"라고 할 때"\n---\n\n적는다' }],
    providers: ['claude', 'codex'],
    folder: undefined,
  });
});

test('모든 프로젝트에서 쓰기를 켜고, 지우기는 물어본 뒤에만 한다', async () => {
  render(<SkillLibrary />);
  const row = await ownRow();
  assert.ok(row.getByText('Claude 꺼짐'));
  assert.ok(row.getByText('Codex 켜짐'));
  assert.ok(row.getByText(/p 폴더 안에서만/));
  fireEvent.click(row.getByRole('button', { name: /Claude/ }));
  await waitFor(() => assert.deepEqual(server.setEverywhere.mock.calls[0][0], { id: SKILLS[0].id, provider: 'claude', enabled: true }));

  fireEvent.click(row.getByRole('button', { name: /삭제/ }));
  assert.equal(server.remove.mock.calls.length, 0);
  const confirm = within(await screen.findByRole('dialog'));
  await waitFor(() => assert.equal((confirm.getByRole('button', { name: '삭제' }) as HTMLButtonElement).disabled, false));
  fireEvent.click(confirm.getByRole('button', { name: '삭제' }));
  await waitFor(() => assert.deepEqual(server.remove.mock.calls[0], [SKILLS[0].id]));
});
