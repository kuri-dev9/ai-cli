import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { ClaudeAccount } from '@/modules/providers/services/claude-account.service.js';
import {
  createClaudeLocalEndpointService,
  readClaudeLocalModel,
} from '@/modules/providers/services/claude-local-endpoint.service.js';

/** 로컬 서버 응답, 설정 파일 쓰기, 계정 목록을 메모리로 대신한다. */
function createHarness(modelsPayload: unknown = { data: [{ id: 'gemma4:12b' }, { id: 'qwen3:8b' }] }) {
  const accounts: ClaudeAccount[] = [];
  const written: Array<{ configDir: string; settings: Record<string, unknown> }> = [];
  const fetched: Array<{ url: string; apiKey: string }> = [];

  const service = createClaudeLocalEndpointService({
    fetchJson: async (url, apiKey) => {
      fetched.push({ url, apiKey });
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

test('listModels는 /v1/models 에서 모델을 읽고 localhost 와 주소 끝의 /v1 을 정리한다', async () => {
  const { service, fetched } = createHarness();

  const result = await service.listModels({ server: 'ollama', baseUrl: 'http://localhost:11434/v1/' });
  assert.deepEqual(result, {
    baseUrl: 'http://127.0.0.1:11434',
    models: [{ id: 'gemma4:12b', contextWindow: null }, { id: 'qwen3:8b', contextWindow: null }],
  });
  assert.deepEqual(fetched, [{ url: 'http://127.0.0.1:11434/v1/models', apiKey: '' }]);
});

test('oMLX 는 8000 번을 기본으로 쓰고 대화용 모델만 남긴다', async () => {
  const { service, fetched } = createHarness({ data: [
    { id: 'Qwen3-Coder', model_type: 'llm', max_model_len: 262144 },
    { id: 'Qwen3.5-VL', model_type: 'vlm', max_model_len: 32768 },
    { id: 'bge-m3', model_type: 'embedding', max_model_len: 8192 },
    { id: 'markitdown', model_type: 'markitdown' },
    { id: 'claude-opus-slot', model_type: 'llm', anthropic_family_tier: 'opus' },
  ] });

  const { models } = await service.listModels({ server: 'omlx', apiKey: ' secret ' });
  assert.deepEqual(models, [
    { id: 'Qwen3-Coder', contextWindow: 262144 },
    { id: 'Qwen3.5-VL', contextWindow: 32768 },
  ]);
  assert.deepEqual(fetched, [{ url: 'http://127.0.0.1:8000/v1/models', apiKey: 'secret' }]);
});

test('listModels rejects non-http URLs', async () => {
  const { service } = createHarness();
  await assert.rejects(() => service.listModels({ baseUrl: 'file:///etc/passwd' }), /http/);
});

test('connect 는 모든 모델 별칭을 로컬 모델로 묶는 settings.json 을 쓴다', async () => {
  const { service, written, accounts } = createHarness();

  const account = await service.connect({ baseUrl: 'http://localhost:11434', model: 'gemma4:12b' });
  assert.equal(account.label, 'Ollama · gemma4:12b');
  assert.equal(account.configDir, '/homes/local-gemma4-12b');
  assert.equal(accounts.length, 1);

  const env = written[0].settings.env as Record<string, string>;
  assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'ollama');
  assert.equal(env.ANTHROPIC_API_KEY, '');
  assert.equal('CLAUDE_CODE_MAX_CONTEXT_TOKENS' in env, false);
  for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
    assert.equal(env[key], 'gemma4:12b');
  }
});

test('같은 이름의 모델도 oMLX 와 Ollama 는 따로 등록된다', async () => {
  const { service, written, accounts } = createHarness();

  await service.connect({ server: 'ollama', model: 'qwen3' });
  const omlx = await service.connect({ server: 'omlx', model: 'qwen3', apiKey: 'secret', contextWindow: 131072 });
  assert.equal(omlx.label, 'oMLX · qwen3');
  assert.equal(accounts.length, 2);
  const env = written[1].settings.env as Record<string, string>;
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'secret');
  assert.equal(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, '131072');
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

test('실제 파일과 서버로: 키가 틀리면 알려 주고, 연결한 내용은 키 없이 되읽는다', async (t) => {
  const homesDir = await mkdtemp(path.join(os.tmpdir(), 'local-homes-'));
  const server = http.createServer((req, res) => {
    const allowed = req.headers.authorization === 'Bearer secret';
    res.writeHead(allowed ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(allowed ? { data: [{ id: 'm', model_type: 'llm', max_model_len: 65536 }] } : {}));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => {
    server.close();
    await rm(homesDir, { recursive: true, force: true });
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const service = createClaudeLocalEndpointService({
    homesDir,
    listAccounts: () => [],
    addAccount: (input) => ({ id: 'a', ...input }),
  });

  await assert.rejects(
    () => service.listModels({ server: 'omlx', baseUrl, apiKey: 'wrong' }),
    { code: 'LOCAL_ENDPOINT_API_KEY_REQUIRED', statusCode: 400 },
  );
  const { models } = await service.listModels({ server: 'omlx', baseUrl, apiKey: 'secret' });
  const account = await service.connect({
    server: 'omlx', baseUrl, apiKey: 'secret', model: models[0].id, contextWindow: models[0].contextWindow,
  });

  assert.deepEqual(readClaudeLocalModel(account.configDir, homesDir), {
    server: 'omlx', baseUrl, model: 'm', contextWindow: 65536,
  });
  assert.equal((await stat(path.join(account.configDir ?? '', 'settings.json'))).mode & 0o777, 0o600);
  // 로그인 계정은 로컬 모델이 아니다.
  assert.equal(readClaudeLocalModel(null, homesDir), null);
  assert.equal(readClaudeLocalModel('/somewhere/.claude-work', homesDir), null);
});

test('llama.cpp 는 8080 번을 기본으로 쓰고, 실제 컨텍스트 크기를 /props 에서 읽는다', async () => {
  const fetched: string[] = [];
  const service = createClaudeLocalEndpointService({
    fetchJson: async (url) => {
      fetched.push(url);
      return url.endsWith('/props')
        ? { default_generation_settings: { n_ctx: 65536 } }
        : { data: [{ id: 'qwen4-35b-q4_k_m.gguf', meta: { n_ctx_train: 262144 } }] };
    },
    writeSettings: async () => {},
    listAccounts: () => [],
    addAccount: (input) => ({ id: 'id-0', ...input }),
    homesDir: '/homes',
  });

  const { models } = await service.listModels({ server: 'llamacpp' });
  assert.deepEqual(fetched, ['http://127.0.0.1:8080/v1/models', 'http://127.0.0.1:8080/props']);
  // 학습 때 크기(n_ctx_train)가 아니라 띄울 때 준 -c 값이어야 한다.
  assert.deepEqual(models, [{ id: 'qwen4-35b-q4_k_m.gguf', contextWindow: 65536 }]);
});

test('llama.cpp 의 /props 를 읽지 못해도 모델 목록은 그대로 준다', async () => {
  const service = createClaudeLocalEndpointService({
    fetchJson: async (url) => {
      if (url.endsWith('/props')) throw new Error('HTTP 404');
      return { data: [{ id: 'qwen4' }] };
    },
  });
  const { models } = await service.listModels({ server: 'llamacpp' });
  assert.deepEqual(models, [{ id: 'qwen4', contextWindow: null }]);
});

test('llama.cpp 로 연결한 모델은 자기 집 이름으로 llama.cpp 인 줄 안다', async (t) => {
  const homes = await mkdtemp(path.join(os.tmpdir(), 'llamacpp-home-'));
  t.after(() => rm(homes, { recursive: true, force: true }));
  const service = createClaudeLocalEndpointService({
    listAccounts: () => [],
    addAccount: (input) => ({ id: 'id-0', ...input }),
    homesDir: homes,
  });
  const account = await service.connect({ server: 'llamacpp', baseUrl: 'http://10.0.0.5:8080', model: 'qwen4', contextWindow: 65536 });

  assert.equal(path.basename(account.configDir ?? ''), 'llamacpp-qwen4');
  assert.equal(account.label, 'llama.cpp · qwen4');
  assert.deepEqual(readClaudeLocalModel(account.configDir, homes), {
    server: 'llamacpp', baseUrl: 'http://10.0.0.5:8080', model: 'qwen4', contextWindow: 65536,
  });
});
