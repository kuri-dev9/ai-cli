import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createAgentSdkUpdateReader } from '@/shared/agent-sdk-updates.js';

test('확인 결과 파일의 새 버전 목록을 읽고, 파일이 없거나 깨지면 빈 목록이다', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-sdk-updates-'));
  const stateFile = path.join(directory, 'agent-sdk-update.json');
  try {
    const read = createAgentSdkUpdateReader(stateFile);
    assert.deepEqual(read(), []);

    await writeFile(stateFile, JSON.stringify({
      checkedAt: '2026-12-09T00:00:00.000Z',
      updates: [{ name: '@openai/codex', installed: '0.175.0', latest: '0.176.0' }, { name: 1 }],
    }));
    assert.deepEqual(read(), [{ name: '@openai/codex', installed: '0.175.0', latest: '0.176.0' }]);

    await writeFile(stateFile, '{ 깨진 파일');
    assert.deepEqual(read(), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('같은 버전을 넣다 검사에 실패한 기록이 있으면 failed 를 붙이고, 더 새 버전이 나오면 떼어 낸다', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-sdk-updates-'));
  const stateFile = path.join(directory, 'agent-sdk-update.json');
  const update = { name: '@openai/codex', installed: '0.175.0', latest: '0.177.0' };
  try {
    const read = createAgentSdkUpdateReader(stateFile);
    await writeFile(stateFile, JSON.stringify({
      updates: [update],
      failed: { summary: '@openai/codex 0.175.0 → 0.177.0', reason: 'Command failed: npm test' },
    }));
    assert.deepEqual(read(), [{ ...update, failed: true }]);

    // 확인이 더 새 버전을 찾으면 아직 시도하지 않은 것이다.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writeFile(stateFile, JSON.stringify({
      updates: [{ ...update, latest: '0.178.0' }],
      failed: { summary: '@openai/codex 0.175.0 → 0.177.0' },
    }));
    assert.deepEqual(read(), [{ ...update, latest: '0.178.0' }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
