import assert from 'node:assert/strict';
import test from 'node:test';

import type { ClaudeAccount } from '@/modules/providers/services/claude-account.service.js';
import { createClaudeLocalEndpointService } from '@/modules/providers/services/claude-local-endpoint.service.js';

/** 로컬 서버 응답, 설정 파일 쓰기, 계정 목록을 메모리로 대신한다. */
function createHarness(modelsPayload: unknown = { data: [{ id: 'gemma4:12b' }, { id: 'qwen3:8b' }] }) {
  const accounts: ClaudeAccount[] = [];
  const written: Array<{ configDir: string; settings: Record<string, unknown> }> = [];
  const fetched: string[] = [];

  const service = createClaudeLocalEndpointService({
    fetchJson: async (url) => {
      fetched.push(url);
      return modelsPayload;
    },
    writeSettings: async (configDir, settings) => {
      written.push({ configDir, settings });
    },
    listAccounts: () => accounts,
    addAccount: (input) => {
      const account = { id: `id-${accounts.length}`, ...input };
      accounts.push(account);
      return account;
    },
    homesDir: '/homes',
  });

  return { service, accounts, written, fetched };
}

test('listModels reads ids from the OpenAI-compatible /v1/models endpoint', async () => {
  const { service, fetched } = createHarness();

  const result = await service.listModels('http://localhost:11434/');
  assert.deepEqual(result, { baseUrl: 'http://localhost:11434', models: ['gemma4:12b', 'qwen3:8b'] });
  assert.deepEqual(fetched, ['http://localhost:11434/v1/models']);
});

test('listModels rejects non-http URLs', async () => {
  const { service } = createHarness();
  await assert.rejects(() => service.listModels('file:///etc/passwd'), /http/);
});

test('connect writes a settings.json that points every model alias at the local model', async () => {
  const { service, written, accounts } = createHarness();

  const account = await service.connect({ baseUrl: 'http://localhost:11434', model: 'gemma4:12b' });
  assert.equal(account.label, 'Ollama · gemma4:12b');
  assert.equal(account.configDir, '/homes/local-gemma4-12b');
  assert.equal(accounts.length, 1);

  const env = written[0].settings.env as Record<string, string>;
  assert.equal(env.ANTHROPIC_BASE_URL, 'http://localhost:11434');
  assert.equal(env.ANTHROPIC_API_KEY, '');
  for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
    assert.equal(env[key], 'gemma4:12b');
  }
});

test('connecting the same model twice reuses the existing account', async () => {
  const { service, accounts } = createHarness();

  const first = await service.connect({ model: 'gemma4:12b' });
  const second = await service.connect({ model: 'gemma4:12b' });
  assert.equal(second.id, first.id);
  assert.equal(accounts.length, 1);
});

test('connect requires a model', async () => {
  const { service } = createHarness();
  await assert.rejects(() => service.connect({ model: '  ' }), /model is required/);
});
