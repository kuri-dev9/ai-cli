#!/usr/bin/env node
// 설치된 에이전트 SDK 로 Claude 와 Codex 에 짧은 질문을 하나씩 실제로 보내 본다.
//
//   node scripts/agent-sdk-smoke.mjs
//
// 타입 검사와 단위 테스트는 SDK 를 가짜로 바꿔 돌리므로, SDK 가 실제로 띄우는
// 실행 파일과 맞지 않는 문제는 잡지 못한다. 실제로 Claude SDK 0.3.337 이
// PATH 의 예전 Claude Code(2.1.308)와 만나 세션이 시작하자마자 끝난 적이 있다.
// 그 문제는 MCP 서버 설정을 넘길 때만 드러나서, 여기서도 하나 실어 보낸다.
//
// Claude Code 경로는 앱과 같은 규칙을 따른다: .env 의 CLAUDE_CLI_PATH 가 있으면
// 그것, 없으면 SDK 에 들어 있는 것. 하나라도 실패하면 종료 코드 1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 120_000;
const PROMPT = 'Reply with exactly the word: ok';

function log(message) {
  console.log(`[agent-sdk-smoke] ${message}`);
}

/** 서버처럼 .env 를 읽되, 이미 있는 환경 변수가 이긴다. */
function readEnvValue(name) {
  if (process.env[name]?.trim()) return process.env[name].trim();
  try {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, '.env'), 'utf8');
    const line = content.split('\n').find((entry) => entry.trim().startsWith(`${name}=`));
    return line ? line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '') || undefined : undefined;
  } catch {
    return undefined;
  }
}

async function withTimeout(label, work) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await work(controller);
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`${label}: ${TIMEOUT_MS / 1000}초 안에 답이 없습니다`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function smokeClaude(workingDirectory) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const cliPath = readEnvValue('CLAUDE_CLI_PATH');
  return withTimeout('Claude', async (abortController) => {
    let result = null;
    for await (const message of query({
      prompt: PROMPT,
      options: {
        abortController,
        cwd: workingDirectory,
        maxTurns: 1,
        allowedTools: [],
        ...(cliPath ? { pathToClaudeCodeExecutable: cliPath } : {}),
        // 앱의 세션도 MCP 서버를 싣는다. 이 서버는 바로 끝나지만, 설정을 넘기는
        // 방식이 실행 파일과 맞는지는 이것으로 드러난다.
        mcpServers: { smoke: { type: 'stdio', command: process.execPath, args: ['-e', ''] } },
      },
    })) {
      if (message.type === 'result') result = message;
    }
    if (!result || result.subtype !== 'success' || result.is_error) {
      throw new Error(`Claude: 정상 결과가 아닙니다 (${result?.subtype ?? '결과 없음'})`);
    }
    return `Claude${cliPath ? ` (${cliPath})` : ''}: ${String(result.result).trim().slice(0, 40)}`;
  });
}

async function smokeCodex(workingDirectory) {
  const { Codex } = await import('@openai/codex-sdk');
  return withTimeout('Codex', async (abortController) => {
    const thread = new Codex().startThread({ workingDirectory, skipGitRepoCheck: true, sandboxMode: 'read-only' });
    const turn = await thread.run(PROMPT, { signal: abortController.signal });
    if (!turn.finalResponse?.trim()) throw new Error('Codex: 빈 답입니다');
    return `Codex: ${turn.finalResponse.trim().slice(0, 40)}`;
  });
}

const workingDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sdk-smoke-'));
let failed = false;
try {
  for (const smoke of [smokeClaude, smokeCodex]) {
    try {
      log(`통과 — ${await smoke(workingDirectory)}`);
    } catch (error) {
      failed = true;
      log(`실패 — ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    }
  }
} finally {
  fs.rmSync(workingDirectory, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
