import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

// 로컬 모델의 집은 홈 폴더 아래로 정해져 있다. 진짜 홈을 건드리지 않게 먼저 바꾸고 불러온다.
const home = mkdtempSync(path.join(tmpdir(), 'local-model-name-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.DATABASE_PATH = path.join(home, 'auth.db');
const { closeConnection, initializeDatabase, sessionsDb } = await import('@/modules/database/index.js');
const { claudeAccountService } = await import('@/modules/providers/services/claude-account.service.js');
const { shortenModelName } = await import('@/modules/providers/services/claude-local-endpoint.service.js');
const { sessionsService } = await import('@/modules/providers/services/sessions.service.js');

after(() => {
  closeConnection();
  rmSync(home, { recursive: true, force: true });
});

test('로컬 모델 계정으로 도는 대화에만 그 모델의 이름을 붙인다', async () => {
  await initializeDatabase();
  const configDir = path.join(home, '.claude-code-ui', 'claude-homes', 'omlx-qwen');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({
    env: { ANTHROPIC_MODEL: 'Qwen4-35B-A3B-oQ4e-mtp', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8000' },
  }));
  const local = claudeAccountService.addAccount({ label: 'oMLX · Qwen4-35B-A3B-oQ4e-mtp', configDir });
  const signedIn = claudeAccountService.addAccount({ label: '회사', configDir: path.join(home, '.claude-work') });
  for (const [id, accountId] of [['local-chat', local.id], ['work-chat', signedIn.id], ['default-chat', null]] as const) {
    sessionsDb.createAppSession(id, 'claude', '/home/user/local-project');
    if (accountId) sessionsDb.setSessionClaudeAccount(id, accountId);
  }

  const readLocalModel = (id: string) => sessionsService.getSessionDetailsById(id).localModel;
  assert.deepEqual(readLocalModel('local-chat'), { accountId: local.id, name: 'Qwen4 35B', model: 'Qwen4-35B-A3B-oQ4e-mtp' });
  assert.equal(readLocalModel('work-chat'), undefined);
  assert.equal(readLocalModel('default-chat'), undefined);

  claudeAccountService.updateAccount(local.id, { label: '코딩 담당' });
  const recent = sessionsService.listRecentSessions(10, 0).conversations;
  assert.deepEqual(recent.flatMap((row) => row.localModel?.name ?? []), ['코딩 담당']);
});

test('긴 모델 이름을 알아볼 만큼만 줄인다', () => {
  const names = {
    'Qwen4-35B-A3B-oQ4e-mtp': 'Qwen4 35B',
    'gemma4:12b': 'Gemma4 12B',
    'mlx-community/gemma-4-e4b-it-4bit': 'Gemma 4 E4B',
    'gpt-oss:20b': 'GPT-OSS 20B',
    'deepseek-r1:8b': 'DeepSeek r1 8B',
    'Mixtral-8x7B-Instruct-v0.1': 'Mixtral 8x7B',
    'llama3.3:latest': 'Llama3.3',
    'my-model-4bit': 'My model',
  };
  for (const [model, name] of Object.entries(names)) assert.equal(shortenModelName(model), name);
});
