import assert from 'node:assert/strict';
import test from 'node:test';

import type { AgentSdkUpdate } from '@/shared/types.js';

import { createServerRestartService } from '../server-restart.service.js';

function createService(options: { managed?: boolean; updates?: AgentSdkUpdate[]; result?: Promise<void> } = {}) {
  let runs = 0;
  const service = createServerRestartService({
    isManagedByRunScript: () => options.managed ?? true,
    readAgentSdkUpdates: () => options.updates ?? [],
    runRestart: () => {
      runs += 1;
      return options.result ?? new Promise(() => {});
    },
    logError: () => undefined,
  });
  return { service, countRuns: () => runs };
}

test('한 번만 재시작하고 진행 중임을 알린다', () => {
  const { service, countRuns } = createService();
  service.restart();
  assert.deepEqual(service.readState(), { available: true, status: 'running' });
  assert.throws(() => service.restart(), { code: 'RESTART_RUNNING' });
  assert.equal(countRuns(), 1);
});

test('빌드가 깨지면 실패로 남고 다시 시도할 수 있다', async () => {
  const { service, countRuns } = createService({ result: Promise.reject(new Error('빌드 실패')) });
  service.restart();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.readState().status, 'failed');
  service.restart();
  assert.equal(countRuns(), 2);
});

test('run.sh 로 켠 서버가 아니거나 SDK 설치 중이면 재시작하지 않는다', () => {
  const unmanaged = createService({ managed: false });
  assert.throws(() => unmanaged.service.restart(), { code: 'RESTART_UNAVAILABLE' });
  const installing = createService({ updates: [{ name: '@openai/codex', installed: '1', latest: '2', status: 'running' }] });
  assert.throws(() => installing.service.restart(), { code: 'AGENT_SDK_UPDATE_RUNNING' });
  assert.equal(unmanaged.countRuns() + installing.countRuns(), 0);
});
