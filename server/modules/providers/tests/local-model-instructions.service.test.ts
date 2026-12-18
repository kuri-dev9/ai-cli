import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createLocalModelInstructionsService } from '@/modules/providers/services/local-model-instructions.service.js';

async function withService(run: (context: {
  service: ReturnType<typeof createLocalModelInstructionsService>;
  omlxHome: string;
  ollamaHome: string;
}) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'local-instructions-'));
  const omlxHome = path.join(root, 'omlx-qwen');
  const ollamaHome = path.join(root, 'local-gemma');
  await Promise.all([mkdir(omlxHome), mkdir(ollamaHome)]);
  try {
    await run({
      omlxHome,
      ollamaHome,
      service: createLocalModelInstructionsService({
        sharedDir: path.join(root, 'shared'),
        listAccounts: () => [
          { id: 'me', label: '내 계정', configDir: path.join(root, 'login') },
          { id: 'qwen', label: 'qwen', configDir: omlxHome },
          { id: 'gemma', label: 'gemma', configDir: ollamaHome },
        ],
        readLocalModel: (configDir) => (configDir === omlxHome || configDir === ollamaHome
          ? { server: configDir === omlxHome ? 'omlx' : 'ollama', baseUrl: 'http://x', model: 'm', contextWindow: null }
          : null),
      }),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('모델 지침은 그 집의 CLAUDE.md 이고, 로그인 계정은 대상이 아니다', async () => {
  await withService(async ({ service, omlxHome }) => {
    await writeFile(path.join(omlxHome, 'CLAUDE.md'), '직접 쓴 글\n');
    assert.deepEqual(service.readAll(), { all: '', omlx: '', ollama: '', llamacpp: '', qwen: '직접 쓴 글', gemma: '' });

    await service.write({ scope: 'qwen', text: '고친 글', previous: '직접 쓴 글' });
    assert.equal(await readFile(path.join(omlxHome, 'CLAUDE.md'), 'utf8'), '고친 글\n');
    await assert.rejects(service.write({ scope: 'me', text: 'x', previous: '' }), { code: 'LOCAL_INSTRUCTIONS_UNKNOWN_SCOPE' });
    await assert.rejects(service.write({ scope: '../evil', text: 'x', previous: '' }), { code: 'LOCAL_INSTRUCTIONS_UNKNOWN_SCOPE' });
  });
});

test('공통 지침과 그 서버의 지침만 지시문에 붙는다', async () => {
  await withService(async ({ service, omlxHome, ollamaHome }) => {
    assert.equal(service.buildPrompt(omlxHome), '');
    await service.write({ scope: 'all', text: '한국어로 답한다.', previous: '' });
    await service.write({ scope: 'omlx', text: 'oMLX 만의 글', previous: '' });

    assert.match(service.buildPrompt(omlxHome), /한국어로 답한다\.\n\noMLX 만의 글$/);
    assert.match(service.buildPrompt(ollamaHome), /한국어로 답한다\.$/);
    assert.equal(service.buildPrompt(null), '');

    await service.write({ scope: 'all', text: ' ', previous: '한국어로 답한다.' });
    assert.equal(service.buildPrompt(ollamaHome), '');
  });
});

test('읽은 뒤에 바뀐 지침은 덮어쓰지 않는다', async () => {
  await withService(async ({ service, omlxHome }) => {
    await writeFile(path.join(omlxHome, 'CLAUDE.md'), '모델이 고친 글');
    await assert.rejects(service.write({ scope: 'qwen', text: '새 글', previous: '' }), { code: 'LOCAL_INSTRUCTIONS_CHANGED' });
    assert.equal(service.readAll().qwen, '모델이 고친 글');
  });
});
