import assert from 'node:assert/strict';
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
};

// 스크립트는 서버 빌드 밖의 순수 JS 라 주소로 불러온다.
const script = await import(pathToFileURL(path.resolve('scripts/agent-sdk-update.mjs')).href) as UpdateScript;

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
