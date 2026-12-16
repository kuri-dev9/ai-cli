import { query } from '@anthropic-ai/claude-agent-sdk';

import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import type { SkillCli } from '@/modules/providers/services/disabled-skills.service.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';

/** CLI 가 스스로 알려 준 스킬 하나. 파일을 뒤져서는 알 수 없는 기본·동기화 스킬도 들어 있다. */
export type CliSkill = {
  /** 부를 때 쓰는 이름. 플러그인 스킬은 `플러그인:스킬` 꼴이다. */
  name: string;
  description: string;
  /** SKILL.md 경로. CLI 에 내장된 스킬은 없다. */
  path?: string;
  /** 사용자가 `/이름` 으로 부를 수 있는지. 모델만 쓰는 스킬이 있다. */
  invocable: boolean;
};

const PROBE_TIMEOUT_MS = 15_000;

/** 아무 말도 보내지 않는 입력. 목록만 묻고 닫으므로 모델을 부르지 않는다. */
const idleInput: AsyncIterable<never> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
};

async function readClaudeSkills(cwd: string): Promise<CliSkill[]> {
  const configuredCliPath = process.env.CLAUDE_CLI_PATH?.trim();
  const executable = configuredCliPath ? resolveClaudeCodeExecutablePath(configuredCliPath) : undefined;
  const session = query({
    prompt: idleInput,
    options: {
      cwd,
      settingSources: ['project', 'user', 'local'],
      // 목록만 필요하다. MCP 서버를 띄우거나 훅을 돌리지 않는다.
      strictMcpConfig: true,
      settings: { disableAllHooks: true },
      ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Claude did not list its skills in time')), PROBE_TIMEOUT_MS);
    });
    const [{ skills }, commands, usage] = await Promise.race([
      Promise.all([session.reloadSkills(), session.supportedCommands(), session.getContextUsage()]),
      timeout,
    ]);
    const invocable = new Set(commands.map((command) => command.name));
    const pathByName = new Map<string, string>();
    for (const entry of usage.skills?.skillFrontmatter ?? []) {
      const { path } = entry as { path?: unknown };
      if (typeof path === 'string') pathByName.set(entry.name, path);
    }
    return skills.map((skill) => ({
      name: skill.name,
      // CLI 가 끝에 붙이는 "(user)" 같은 출처 표시는 앱이 따로 보여 준다.
      description: skill.description.replace(/\s*\((?:user|project|local|plugin|managed)[^()]*\)$/, ''),
      path: pathByName.get(skill.name),
      invocable: invocable.has(skill.name),
    }));
  } finally {
    clearTimeout(timer);
    session.close();
  }
}

async function readCodexSkills(cwd: string): Promise<CliSkill[]> {
  const skills = await codexAppServer.listSkills(cwd);
  return skills.map((skill) => ({ ...skill, invocable: true }));
}

/** 이 폴더에서 CLI 가 실제로 쓰는 스킬. skill-library 서비스가 설정 화면과 채팅 메뉴에 쓴다. */
export function readCliSkills(provider: SkillCli, cwd: string): Promise<CliSkill[]> {
  return provider === 'claude' ? readClaudeSkills(cwd) : readCodexSkills(cwd);
}
