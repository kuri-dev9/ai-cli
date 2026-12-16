import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createAgentSdkUpdateReader } from '@/shared/agent-sdk-updates.js';

const SERVER_STARTED_AT = Date.parse('2026-12-16T00:00:00.000Z');
const CODEX = { name: '@openai/codex', installed: '0.177.4', latest: '0.178.0' };

/** 상태 파일에 내용을 쓰고, 새로 만든 읽기 함수의 결과를 돌려준다. */
async function readWith(content: unknown, alivePids: number[] = []) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-sdk-updates-'));
  const stateFile = path.join(directory, 'agent-sdk-update.json');
  try {
    if (content !== undefined) {
      await writeFile(stateFile, typeof content === 'string' ? content : JSON.stringify(content));
    }
    return createAgentSdkUpdateReader(stateFile, {
      serverStartedAt: SERVER_STARTED_AT,
      isProcessAlive: (pid) => alivePids.includes(pid),
    })();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('새 버전 목록을 읽고, 파일이 없거나 깨지면 빈 목록이다', async () => {
  assert.deepEqual(await readWith(undefined), []);
  assert.deepEqual(await readWith('{ 깨진 파일'), []);
  assert.deepEqual(await readWith({ updates: [CODEX, { name: 1 }] }), [{ ...CODEX, status: 'available' }]);
});

test('같은 버전에서 실패한 기록만 실패로 보이고, 예전 형식의 기록은 무시한다', async () => {
  const failed = { '@openai/codex': { latest: '0.178.0', reason: 'Command failed: npm test' } };
  assert.deepEqual(await readWith({ updates: [CODEX], failed }), [
    { ...CODEX, status: 'failed', reason: 'Command failed: npm test' },
  ]);
  assert.deepEqual(await readWith({ updates: [{ ...CODEX, latest: '0.179.0' }], failed }), [
    { ...CODEX, latest: '0.179.0', status: 'available' },
  ]);
  assert.deepEqual(await readWith({ updates: [CODEX], failed: { at: 'x', summary: 'y', reason: 'z' } }), [
    { ...CODEX, status: 'available' },
  ]);
});

test('건너뛴 버전은 감추고, 더 새 버전이 나오면 다시 알린다', async () => {
  const skipped = { '@openai/codex': '0.178.0' };
  assert.deepEqual(await readWith({ updates: [CODEX], skipped }), []);
  assert.deepEqual(await readWith({ updates: [{ ...CODEX, latest: '0.179.0' }], skipped }), [
    { ...CODEX, latest: '0.179.0', status: 'available' },
  ]);
});

test('설치 중이면 단계를 보여주고, 설치 프로세스가 죽었으면 실패로 보인다', async () => {
  const running = { at: new Date().toISOString(), pid: 4242, names: ['@openai/codex'], step: 'test' };
  assert.deepEqual(await readWith({ updates: [CODEX], running }, [4242]), [
    { ...CODEX, status: 'running', step: 'test' },
  ]);
  const [interrupted] = await readWith({ updates: [CODEX], running });
  assert.equal(interrupted?.status, 'failed');
});

test('설치를 마친 버전은 서버가 다시 뜰 때까지만 보인다', async () => {
  const applied = (at: string) => ({ updates: [], applied: { '@openai/codex': { installed: '0.177.4', latest: '0.178.0', at } } });
  assert.deepEqual(await readWith(applied('2026-12-16T00:10:00.000Z')), [{ ...CODEX, status: 'applied' }]);
  assert.deepEqual(await readWith(applied('2026-12-15T23:00:00.000Z')), []);
});
