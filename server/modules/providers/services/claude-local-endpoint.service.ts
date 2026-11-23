/**
 * Ollama 같은 로컬 Anthropic 호환 서버를 Claude 계정 하나로 붙이는 기능.
 *
 * 새 런타임을 만들지 않는다. Claude Code 는 `CLAUDE_CONFIG_DIR` 의
 * `settings.json` → `env` 를 그대로 읽으므로, 그 집을 하나 만들어
 * `ANTHROPIC_BASE_URL` 을 로컬 서버로 돌려 두고 계정 목록에 등록하기만 하면
 * 나머지(세션별 계정 선택, 런타임 env 주입)는 기존 계정 기능이 그대로 처리한다.
 *
 * 앱의 모델 선택지는 `default/opus/sonnet/haiku` 같은 별칭이라, 별칭마다
 * `ANTHROPIC_DEFAULT_*_MODEL` 을 같은 로컬 모델로 묶어 어느 걸 골라도 그 모델이 돈다.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { claudeAccountService, type ClaudeAccount } from '@/modules/providers/services/claude-account.service.js';
import { AppError } from '@/shared/utils.js';

export const DEFAULT_LOCAL_ENDPOINT_BASE_URL = 'http://localhost:11434';

const LOCAL_HOMES_DIR = path.join(os.homedir(), '.claude-code-ui', 'claude-homes');
const MODEL_LIST_TIMEOUT_MS = 5_000;

type ClaudeLocalEndpointDependencies = {
  fetchJson: (url: string) => Promise<unknown>;
  writeSettings: (configDir: string, settings: Record<string, unknown>) => Promise<void>;
  listAccounts: () => ClaudeAccount[];
  addAccount: (input: { label: string; configDir: string | null }) => ClaudeAccount;
  homesDir: string;
};

/** http(s) URL 만 받고 끝의 `/` 는 떼어 낸다. */
export const normalizeBaseUrl = (value: unknown): string => {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_LOCAL_ENDPOINT_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError('baseUrl is not a valid URL.', { code: 'LOCAL_ENDPOINT_INVALID_URL', statusCode: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('baseUrl must be http(s).', { code: 'LOCAL_ENDPOINT_INVALID_URL', statusCode: 400 });
  }
  return parsed.toString().replace(/\/+$/, '');
};

/** 모델 이름을 디렉터리 이름으로 쓸 수 있게 바꾼다 (`gemma4:12b` → `gemma4-12b`). */
const slugify = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'model';

export const buildLocalEndpointSettings = (baseUrl: string, model: string): Record<string, unknown> => ({
  env: {
    ANTHROPIC_BASE_URL: baseUrl,
    // Ollama 는 토큰을 검사하지 않는다. 빈 API 키는 서버 env 에 있는 진짜 키가
    // 로컬 서버로 새어 나가지 않게 덮어쓰는 용도다.
    ANTHROPIC_AUTH_TOKEN: 'ollama',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  },
});

const defaultFetchJson = async (url: string): Promise<unknown> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
};

const defaultWriteSettings = async (configDir: string, settings: Record<string, unknown>): Promise<void> => {
  await mkdir(configDir, { recursive: true });
  await writeFile(path.join(configDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
};

export function createClaudeLocalEndpointService(
  dependencies: Partial<ClaudeLocalEndpointDependencies> = {},
) {
  const {
    fetchJson = defaultFetchJson,
    writeSettings = defaultWriteSettings,
    listAccounts = () => claudeAccountService.listAccounts(),
    addAccount = (input) => claudeAccountService.addAccount(input),
    homesDir = LOCAL_HOMES_DIR,
  } = dependencies;

  return {
    /** OpenAI 호환 `/v1/models` 로 설치된 모델 이름을 읽는다 (Ollama·LM Studio 공통). */
    async listModels(baseUrlInput: unknown): Promise<{ baseUrl: string; models: string[] }> {
      const baseUrl = normalizeBaseUrl(baseUrlInput);
      let payload: unknown;
      try {
        payload = await fetchJson(`${baseUrl}/v1/models`);
      } catch (error) {
        throw new AppError(`Cannot reach ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`, {
          code: 'LOCAL_ENDPOINT_UNREACHABLE',
          statusCode: 502,
        });
      }

      const data = (payload as { data?: unknown })?.data;
      const models = Array.isArray(data)
        ? data
          .map((entry) => (entry && typeof entry === 'object' ? (entry as { id?: unknown }).id : null))
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
      return { baseUrl, models };
    },

    /** 그 모델 전용 Claude 집을 만들고 계정으로 등록한다. 같은 모델을 다시 연결하면 설정만 새로 쓴다. */
    async connect(input: { baseUrl?: unknown; model?: unknown; label?: unknown }): Promise<ClaudeAccount> {
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      const model = typeof input.model === 'string' ? input.model.trim() : '';
      if (!model) {
        throw new AppError('model is required.', { code: 'LOCAL_ENDPOINT_MODEL_REQUIRED', statusCode: 400 });
      }

      const configDir = path.join(homesDir, `local-${slugify(model)}`);
      await writeSettings(configDir, buildLocalEndpointSettings(baseUrl, model));

      const existing = listAccounts().find((account) => account.configDir === configDir);
      if (existing) {
        return existing;
      }

      const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : `Ollama · ${model}`;
      return addAccount({ label, configDir });
    },
  };
}

export const claudeLocalEndpointService = createClaudeLocalEndpointService();
