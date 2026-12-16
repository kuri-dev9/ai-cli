import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { useSlashCommands } from '@/modules/chat/hooks/useSlashCommands';
import { setSkillsDisabled } from '@/shared/hooks/useDisabledSkills';
import type { Project } from '@/shared/types';
import { resetUserPreferences } from '@/shared/userSettings';

const server = vi.hoisted(() => ({ commands: vi.fn(), usable: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { commands: { list: server.commands }, skillLibrary: { usable: server.usable } } }));

const PROJECT = { projectId: 'p1', fullPath: '/p', path: '/p' } as Project;
const skill = (name: string) => ({ name, command: `/${name}`, scope: 'user', description: name });

const renderMenu = () => renderHook(({ project }) => useSlashCommands({
  selectedProject: project,
  provider: 'claude',
  input: '',
  setInput: () => {},
  textareaRef: { current: null },
  onExecuteCommand: () => {},
}), { initialProps: { project: PROJECT } });

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  server.commands.mockReset().mockResolvedValue({ ok: true, json: async () => ({ builtIn: [{ name: '/help' }], custom: [{ name: '/deploy' }] }) });
  server.usable.mockReset().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { skills: [skill('pdf'), skill('deploy'), skill('docx')] } }) });
});

const names = (commands: Array<{ name: string }>) => commands.map((command) => command.name);

test('단추마다 자기 종류만 보이고, 다른 단추를 누르면 닫지 않고 바뀐다', async () => {
  const { result } = renderMenu();
  await waitFor(() => assert.equal(result.current.slashCommands.length, 4));

  act(() => result.current.handleToggleCommandMenu('skills'));
  assert.deepEqual(names(result.current.filteredCommands), ['/pdf', '/docx']);
  act(() => result.current.handleToggleCommandMenu('commands'));
  assert.equal(result.current.showCommandMenu, true);
  // 사용자 명령과 이름이 같은 스킬은 명령 쪽에만 남는다.
  assert.deepEqual(names(result.current.filteredCommands), ['/help', '/deploy']);
  act(() => result.current.handleToggleCommandMenu('commands'));
  assert.equal(result.current.showCommandMenu, false);

  act(() => result.current.handleCommandInputChange('/', 1));
  assert.equal(result.current.filteredCommands.length, 4);
});

test('스킬을 기다리는 동안에도 명령은 보이고, 끈 스킬은 바로 사라진다', async () => {
  let answer: (value: unknown) => void = () => {};
  server.usable.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  const { result } = renderMenu();
  await waitFor(() => assert.deepEqual(names(result.current.slashCommands), ['/help', '/deploy']));
  assert.equal(result.current.isLoadingSkills, true);

  await act(async () => answer({ ok: true, json: async () => ({ data: { skills: [skill('pdf')] } }) }));
  assert.ok(names(result.current.slashCommands).includes('/pdf'));
  act(() => setSkillsDisabled(['claude'], ['pdf'], true));
  assert.ok(!names(result.current.slashCommands).includes('/pdf'));
});

test('프로젝트 객체만 새로 와도 CLI 에 다시 묻지 않는다', async () => {
  const { result, rerender } = renderMenu();
  await waitFor(() => assert.equal(result.current.isLoadingSkills, false));
  rerender({ project: { ...PROJECT } });
  assert.equal(server.usable.mock.calls.length, 1);
});
