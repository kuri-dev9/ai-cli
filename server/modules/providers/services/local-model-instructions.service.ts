/**
 * 로컬 모델이 대화마다 읽는 기본 지침.
 *
 * 범위는 모든 로컬 모델, 서버(oMLX·Ollama·llama.cpp)마다 그 모델 전체, 모델 하나다.
 * 앞의 셋은 앱이 파일로 두고 턴마다 시스템 지시문에 붙인다 — 나중에 연결하는
 * 모델도 따로 손대지 않고 따르게 된다. 모델 하나의 지침은 그 모델 집의
 * `CLAUDE.md` 그대로다. Claude Code 가 스스로 읽고, 모델이나 사용자가 직접 고친
 * 내용도 화면에 그대로 보인다.
 */

import { readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { claudeAccountService, type ClaudeAccount } from '@/modules/providers/services/claude-account.service.js';
import { readClaudeLocalModel, type ClaudeLocalModel } from '@/modules/providers/services/claude-local-endpoint.service.js';
import { AppError } from '@/shared/utils.js';

const SHARED_SCOPES = ['all', 'omlx', 'ollama', 'llamacpp'] as const;

/** 지침은 턴마다 읽힌다. 길수록 로컬 모델의 첫 답이 늦어지므로 넉넉하되 끝은 둔다. */
const MAX_LENGTH = 20_000;

type LocalModelInstructionsDependencies = {
  sharedDir: string;
  listAccounts: () => ClaudeAccount[];
  readLocalModel: (configDir: string | null | undefined) => ClaudeLocalModel | null;
};

const readText = (filePath: string): string => {
  try {
    return readFileSync(filePath, 'utf8').trim();
  } catch (error) {
    // 없는 파일은 지침이 없는 것이다. 다른 오류를 빈 글로 넘기면 저장할 때 덮어쓰게 된다.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
};

export function createLocalModelInstructionsService(dependencies: Partial<LocalModelInstructionsDependencies> = {}) {
  const {
    sharedDir = path.join(os.homedir(), '.claude-code-ui', 'local-model-instructions'),
    listAccounts = () => claudeAccountService.listAccounts(),
    readLocalModel = (configDir) => readClaudeLocalModel(configDir),
  } = dependencies;

  const sharedPath = (scope: string) => path.join(sharedDir, `${scope}.md`);

  /** 범위 이름(공통 셋, 또는 로컬 모델의 계정 id)마다 지침이 놓인 파일. */
  const listPaths = (): Map<string, string> => {
    const paths = new Map<string, string>(SHARED_SCOPES.map((scope) => [scope, sharedPath(scope)]));
    for (const account of listAccounts()) {
      if (account.configDir && readLocalModel(account.configDir)) {
        paths.set(account.id, path.join(account.configDir, 'CLAUDE.md'));
      }
    }
    return paths;
  };

  return {
    /** 모든 범위의 지침. 없는 것은 빈 글이다. */
    readAll(): Record<string, string> {
      return Object.fromEntries([...listPaths()].map(([scope, filePath]) => [scope, readText(filePath)]));
    },

    /**
     * 한 범위의 지침을 바꾼다. `previous` 는 화면이 고치기 전에 읽은 글이다. 모델이
     * 대화 중에 자기 지침을 고치기도 하므로, 그사이 달라졌으면 덮어쓰지 않는다.
     */
    async write(input: { scope?: unknown; text?: unknown; previous?: unknown }): Promise<{ text: string }> {
      const filePath = typeof input.scope === 'string' ? listPaths().get(input.scope) : undefined;
      if (!filePath) {
        throw new AppError('Unknown instruction scope.', { code: 'LOCAL_INSTRUCTIONS_UNKNOWN_SCOPE', statusCode: 404 });
      }
      if (typeof input.text !== 'string' || input.text.length > MAX_LENGTH) {
        throw new AppError(`text must be a string of at most ${MAX_LENGTH} characters.`, {
          code: 'LOCAL_INSTRUCTIONS_INVALID_TEXT',
          statusCode: 400,
        });
      }
      if (input.previous !== readText(filePath)) {
        throw new AppError('The instructions changed since they were read.', {
          code: 'LOCAL_INSTRUCTIONS_CHANGED',
          statusCode: 409,
        });
      }

      const text = input.text.trim();
      if (text) {
        await mkdir(path.dirname(filePath), { recursive: true });
        await writeFile(filePath, `${text}\n`, 'utf8');
      } else {
        await rm(filePath, { force: true });
      }
      return { text };
    },

    /** Claude 런타임이 턴마다 시스템 지시문에 붙이는 글. 로그인 계정이거나 적은 것이 없으면 빈 글. */
    buildPrompt(configDir: string | null | undefined): string {
      const local = readLocalModel(configDir);
      if (!local) return '';
      try {
        const texts = [readText(sharedPath('all')), readText(sharedPath(local.server))].filter(Boolean);
        return texts.length > 0
          ? ['## Standing instructions from the user', 'Always follow these in every reply.', ...texts].join('\n\n')
          : '';
      } catch (error) {
        // 지침을 못 읽었다고 대화까지 막지는 않는다.
        console.error('[LocalModelInstructions] Failed to read the instructions', {
          error: error instanceof Error ? error.message : String(error),
        });
        return '';
      }
    },
  };
}

export const localModelInstructionsService = createLocalModelInstructionsService();
