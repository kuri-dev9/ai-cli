import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { afterEach, test, vi } from 'vitest';

import { AgentSdkUpdateBanner } from '@/modules/sidebar/AgentSdkUpdateBanner';
import { api } from '@/shared/api';
import type { AgentSdkUpdate } from '@/shared/types';

const t = ((key: string, options?: { name?: string }) => (options?.name ? `${key} ${options.name}` : key)) as unknown as TFunction;

const codex = (status: AgentSdkUpdate['status'], extra: Partial<AgentSdkUpdate> = {}): AgentSdkUpdate[] => (
  ['@openai/codex', '@openai/codex-sdk'].map((name) => ({ name, installed: '0.177.4', latest: '0.178.0', status, ...extra }))
);
const CLAUDE: AgentSdkUpdate = { name: '@anthropic-ai/claude-agent-sdk', installed: '0.3.348', latest: '0.3.349', status: 'available' };

const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('Codex 두 패키지를 한 상자로 묶고, 누르면 함께 설치를 시작한 뒤 상태를 다시 읽는다', async () => {
  const update = vi.spyOn(api.system, 'updateAgentSdk').mockResolvedValue(reply({ success: true }, 202));
  const onChanged = vi.fn(async () => {});
  render(<AgentSdkUpdateBanner updates={codex('available')} onChanged={onChanged} t={t} />);

  assert.equal(screen.getAllByRole('status').length, 1);
  await act(async () => { fireEvent.click(screen.getByText('version.agentSdk.install')); });
  assert.deepEqual(update.mock.calls, [[['@openai/codex', '@openai/codex-sdk']]]);
  assert.equal(onChanged.mock.calls.length, 1);
});

test('실패하면 이유와 함께 다시 시도·건너뛰기를 보여준다', async () => {
  const skip = vi.spyOn(api.system, 'skipAgentSdk').mockResolvedValue(reply({ success: true }));
  render(<AgentSdkUpdateBanner updates={codex('failed', { reason: 'Command failed: npm test' })} onChanged={async () => {}} t={t} />);

  assert.ok(screen.getByText('Command failed: npm test'));
  assert.ok(screen.getByText('version.agentSdk.retry'));
  await act(async () => { fireEvent.click(screen.getByText('version.agentSdk.skip')); });
  assert.deepEqual(skip.mock.calls, [[['@openai/codex', '@openai/codex-sdk']]]);
});

test('하나를 설치하는 동안 다른 것은 설치를 누를 수 없고, 단계가 보인다', () => {
  render(<AgentSdkUpdateBanner updates={[...codex('running', { step: 'test' }), CLAUDE]} onChanged={async () => {}} t={t} />);
  assert.ok(screen.getByText('version.agentSdk.steps.check'));
  assert.equal((screen.getByText('version.agentSdk.install') as HTMLButtonElement).disabled, true);
});

test('요청이 거절되면 이유를 보여준다', async () => {
  vi.spyOn(api.system, 'updateAgentSdk').mockResolvedValue(reply({ success: false, error: { message: '이미 설치가 돌고 있습니다' } }, 409));
  render(<AgentSdkUpdateBanner updates={codex('available')} onChanged={async () => {}} t={t} />);
  await act(async () => { fireEvent.click(screen.getByText('version.agentSdk.install')); });
  assert.ok(screen.getByText('이미 설치가 돌고 있습니다'));
});

test('설치가 끝난 알림은 닫을 수 있다', () => {
  render(<AgentSdkUpdateBanner updates={codex('applied')} onChanged={async () => {}} t={t} />);
  fireEvent.click(screen.getByLabelText('version.agentSdk.close'));
  assert.equal(screen.queryByRole('status'), null);
});
