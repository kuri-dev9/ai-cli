import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

type UpdateScript = {
  bumpManifest(manifest: object, updates: { name: string; latest: string }[]): object;
  findPlatformPackage(
    optionalDependencies: Record<string, string> | undefined,
    platform: string,
    arch: string,
  ): { name: string; spec: string } | null;
  listConnectedPackages(connected: { codex: boolean; claude: object | null }): string[];
};

type ConnectionsScript = {
  isCodexConnected(homeDirectory: string): boolean;
  listClaudeHomes(defaultHome: string | null, registeredHomes: string[], homeDirectory: string): (string | null)[];
  isClaudeHomeConnected(
    home: string | null,
    options: { askLogin: (home: string | null) => boolean | null; homeDirectory: string },
  ): boolean;
};

// 스크립트는 서버 빌드 밖의 순수 JS 라 주소로 불러온다.
const script = await import(pathToFileURL(path.resolve('scripts/agent-sdk-update.mjs')).href) as UpdateScript;
const connections = await import(pathToFileURL(path.resolve('scripts/agent-connections.mjs')).href) as ConnectionsScript;

test('이 컴퓨터용 실행 파일 패키지를 찾는다', () => {
  const codex = {
    '@openai/codex-darwin-x64': 'npm:@openai/codex@0.178.0-darwin-x64',
    '@openai/codex-darwin-arm64': 'npm:@openai/codex@0.178.0-darwin-arm64',
  };
  assert.deepEqual(script.findPlatformPackage(codex, 'darwin', 'arm64'), {
    name: '@openai/codex-darwin-arm64',
    spec: '@openai/codex@0.178.0-darwin-arm64',
  });
  assert.deepEqual(script.findPlatformPackage({ '@anthropic-ai/claude-agent-sdk-linux-x64': '0.3.348' }, 'linux', 'x64'), {
    name: '@anthropic-ai/claude-agent-sdk-linux-x64',
    spec: '@anthropic-ai/claude-agent-sdk-linux-x64@0.3.348',
  });
  assert.equal(script.findPlatformPackage(undefined, 'darwin', 'arm64'), null);
});

test('고정된 버전은 고정으로, ^ 로 적힌 버전은 ^ 로 올린다', () => {
  assert.deepEqual(
    script.bumpManifest(
      { name: 'app', dependencies: { '@openai/codex': '0.177.4', '@openai/codex-sdk': '^0.177.4', react: '^18.0.0' } },
      [{ name: '@openai/codex', latest: '0.178.0' }, { name: '@openai/codex-sdk', latest: '0.178.0' }],
    ),
    { name: 'app', dependencies: { '@openai/codex': '0.178.0', '@openai/codex-sdk': '^0.178.0', react: '^18.0.0' } },
  );
});

test('연결된 에이전트의 패키지만 새 버전을 확인한다', () => {
  const claudePackage = '@anthropic-ai/claude-agent-sdk';
  assert.deepEqual(script.listConnectedPackages({ codex: false, claude: null }), []);
  assert.deepEqual(script.listConnectedPackages({ codex: false, claude: { home: null } }), [claudePackage]);
  assert.deepEqual(script.listConnectedPackages({ codex: true, claude: null }), ['@openai/codex', '@openai/codex-sdk']);
});

test('로그인 정보가 있을 때만 연결된 것으로 본다', (context) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-connections-'));
  context.after(() => fs.rmSync(home, { recursive: true, force: true }));

  assert.equal(connections.isCodexConnected(home), false);
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({ tokens: { access_token: 'x' } }));
  assert.equal(connections.isCodexConnected(home), true);

  const isConnected = (answer: boolean | null) => (
    connections.isClaudeHomeConnected(null, { askLogin: () => answer, homeDirectory: home })
  );
  assert.equal(isConnected(false), false);
  assert.equal(isConnected(null), false);
  assert.equal(isConnected(true), true);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'x' } }));
  assert.equal(isConnected(false), true);
});

test('로컬 모델용 집은 Claude 로그인으로 치지 않는다', () => {
  const localHome = path.join('/home/me', '.claude-code-ui', 'claude-homes', 'omlx-qwen');
  assert.deepEqual(connections.listClaudeHomes(null, [localHome, '/home/me/.claude-work'], '/home/me'), [null, '/home/me/.claude-work']);
});
