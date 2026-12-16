import assert from 'node:assert/strict';
import test from 'node:test';

import type { AgentSdkUpdate } from '@/shared/types.js';

import { createAgentSdkUpdateService } from '../agent-sdk-update.service.js';

const CODEX: AgentSdkUpdate = { name: '@openai/codex', installed: '0.177.4', latest: '0.178.0', status: 'failed' };
const CLAUDE: AgentSdkUpdate = { name: '@anthropic-ai/claude-agent-sdk', installed: '0.3.348', latest: '0.3.349', status: 'available' };

/** 실제 스크립트처럼, 설치를 부르면 조금 뒤 "설치 중"이 되고 끝나면 풀린다. */
function createService(updates: AgentSdkUpdate[], finishScript: Promise<void> = Promise.resolve()) {
  const calls: string[][] = [];
  let runningNames: string[] = [];
  const readUpdates = () => updates.map((update): AgentSdkUpdate => (
    runningNames.includes(update.name) ? { ...update, status: 'running' } : update
  ));
  const service = createAgentSdkUpdateService({
    readUpdates,
    runScript: async (args) => {
      calls.push(args);
      const recording = setTimeout(() => { runningNames = args.slice(1); }, 10);
      await finishScript;
      clearTimeout(recording);
      runningNames = [];
    },
    logError: () => undefined,
  });
  return { calls, service, readUpdates };
}

test('알리고 있는 패키지만 설치하고, 실패했던 버전도 다시 시도할 수 있다', async () => {
  const { calls, service } = createService([CODEX, CLAUDE]);
  await service.startUpdate(['@openai/codex', '--prefix=/tmp']);
  assert.deepEqual(calls, [['apply', '@openai/codex']]);
});

test('알리지 않는 이름이면 아무것도 돌리지 않는다', async () => {
  const { calls, service } = createService([CODEX]);
  await assert.rejects(service.startUpdate(['left-pad']), { code: 'AGENT_SDK_UPDATE_NOT_FOUND' });
  await assert.rejects(service.skipVersions(['left-pad']), { code: 'AGENT_SDK_UPDATE_NOT_FOUND' });
  assert.deepEqual(calls, []);
});

test('설치가 도는 동안 또 누르면 거절하고, 끝나면 다시 받는다', async () => {
  let finish = () => {};
  const { calls, service, readUpdates } = createService([CODEX, CLAUDE], new Promise<void>((resolve) => { finish = resolve; }));
  await service.startUpdate([CODEX.name]);
  assert.equal(readUpdates()[0]?.status, 'running');
  await assert.rejects(service.startUpdate([CLAUDE.name]), { code: 'AGENT_SDK_UPDATE_RUNNING' });
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  await service.startUpdate([CLAUDE.name]);
  assert.equal(calls.length, 2);

  // 서버가 재시작돼 기억을 잃어도, 기록에 설치 중이 있으면 막는다.
  const restarted = createService([{ ...CODEX, status: 'running' }, CLAUDE]);
  await assert.rejects(restarted.service.startUpdate([CLAUDE.name]), { code: 'AGENT_SDK_UPDATE_RUNNING' });
});

test('건너뛰기는 지금 알리는 버전을 그대로 넘긴다', async () => {
  const { calls, service } = createService([CODEX]);
  await service.skipVersions([CODEX.name]);
  assert.deepEqual(calls, [['skip', '@openai/codex@0.178.0']]);
});
