/**
 * oMLX·Ollama 같은 로컬 Anthropic 호환 서버를 Claude 계정 하나로 붙이는 기능.
 *
 * 새 런타임을 만들지 않는다. Claude Code 는 `CLAUDE_CONFIG_DIR` 의
 * `settings.json` → `env` 를 그대로 읽으므로, 그 집을 하나 만들어
 * `ANTHROPIC_BASE_URL` 을 로컬 서버로 돌려 두고 계정 목록에 등록하기만 하면
 * 나머지(세션별 계정 선택, 런타임 env 주입)는 기존 계정 기능이 그대로 처리한다.
 *
 * 무엇으로 연결했는지는 따로 저장하지 않는다. 그 집의 `settings.json` 이 곧
 * 기록이라, 화면·런타임·사용량 계산이 모두 `readClaudeLocalModel` 로 거기서 읽는다.
 */

import { readFileSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { claudeAccountService, type ClaudeAccount } from '@/modules/providers/services/claude-account.service.js';
import type { SessionLocalModel } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

export type LocalServerKind = 'omlx' | 'ollama' | 'llamacpp';

/** `homePrefix` 는 집 이름 앞에 붙는다. `local-` 은 Ollama 만 있던 때부터 쓰던 이름이다. */
const LOCAL_SERVERS: Record<LocalServerKind, { name: string; baseUrl: string; homePrefix: string }> = {
  omlx: { name: 'oMLX', baseUrl: 'http://127.0.0.1:8000', homePrefix: 'omlx-' },
  ollama: { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434', homePrefix: 'local-' },
  // llama.cpp 의 llama-server. Ollama 를 쓸 수 없는 서버(예: CentOS 7)에서 쓴다.
  llamacpp: { name: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080', homePrefix: 'llamacpp-' },
};

/** 계정으로 등록된 로컬 모델 하나. API 키는 담지 않는다 — 화면으로 나가는 값이다. */
export type ClaudeLocalModel = {
  server: LocalServerKind;
  baseUrl: string;
  model: string;
  /** 서버가 알려 준 컨텍스트 크기. Ollama 처럼 알려 주지 않으면 null. */
  contextWindow: number | null;
};

type LocalModelOption = { id: string; contextWindow: number | null };

const LOCAL_HOMES_DIR = path.join(os.homedir(), '.claude-code-ui', 'claude-homes');
const MODEL_LIST_TIMEOUT_MS = 5_000;

type ClaudeLocalEndpointDependencies = {
  fetchJson: (url: string, apiKey: string) => Promise<unknown>;
  writeSettings: (configDir: string, settings: Record<string, unknown>) => Promise<void>;
  listAccounts: () => ClaudeAccount[];
  addAccount: (input: { label: string; configDir: string | null }) => ClaudeAccount;
  homesDir: string;
};

const readServerKind = (value: unknown): LocalServerKind => (
  typeof value === 'string' && Object.hasOwn(LOCAL_SERVERS, value) ? value as LocalServerKind : 'ollama'
);

/** 모델 집 이름의 앞머리로 어느 서버인지 안다. 앞머리가 없던 옛 집은 Ollama 다. */
const serverOfHome = (configDir: string): LocalServerKind => {
  const name = path.basename(configDir);
  const kind = (Object.keys(LOCAL_SERVERS) as LocalServerKind[])
    .find((candidate) => name.startsWith(LOCAL_SERVERS[candidate].homePrefix));
  return kind ?? 'ollama';
};

/**
 * llama-server 가 실제로 쓰는 컨텍스트 크기(`-c`). `/v1/models` 에는 학습 때 크기만 있어
 * `/props` 를 따로 읽는다. 읽지 못하면 null 이고 화면에서 직접 넣는다.
 */
const readLlamaCppContext = (payload: unknown): number | null => {
  const props = payload as { n_ctx?: unknown; default_generation_settings?: { n_ctx?: unknown } } | null;
  return readPositiveInteger(props?.default_generation_settings?.n_ctx ?? props?.n_ctx);
};

const readApiKey = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const readPositiveInteger = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

/** http(s) URL 만 받는다. 끝의 `/` 와, OpenAI 쪽 주소를 붙여 넣었을 때의 `/v1` 은 떼어 낸다. */
export const normalizeBaseUrl = (value: unknown, server: LocalServerKind): string => {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : LOCAL_SERVERS[server].baseUrl;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError('baseUrl is not a valid URL.', { code: 'LOCAL_ENDPOINT_INVALID_URL', statusCode: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('baseUrl must be http(s).', { code: 'LOCAL_ENDPOINT_INVALID_URL', statusCode: 400 });
  }
  // 이 서버는 IPv6 가 막히면 IPv4 로 다시 시도하는 기능을 꺼 둔다(`configure-network.ts`).
  // `localhost` 는 `::1` 로 먼저 풀려, 127.0.0.1 에만 여는 oMLX·Ollama 에 닿지 못한다.
  if (parsed.hostname === 'localhost') parsed.hostname = '127.0.0.1';
  return parsed.toString().replace(/\/+$/, '').replace(/\/v1$/, '');
};

/** 모델 이름을 디렉터리 이름으로 쓸 수 있게 바꾼다 (`gemma4:12b` → `gemma4-12b`). */
const slugify = (value: string): string =>
  value.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'model';

export const buildLocalEndpointSettings = (input: {
  server: LocalServerKind;
  baseUrl: string;
  model: string;
  apiKey: string;
  contextWindow: number | null;
}): Record<string, unknown> => ({
  env: {
    ANTHROPIC_BASE_URL: input.baseUrl,
    // 키를 쓰지 않는 서버에도 빈 값이 아닌 토큰이 있어야 Claude Code 가 로그인을 묻지
    // 않는다. 빈 API 키는 서버 env 에 있는 진짜 키가 새어 나가지 않게 덮어쓰는 용도다.
    ANTHROPIC_AUTH_TOKEN: input.apiKey || input.server,
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: input.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: input.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: input.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: input.model,
    CLAUDE_CODE_SUBAGENT_MODEL: input.model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // 아래 값들은 oMLX 가 `omlx launch claude` 로 띄울 때 주는 것과 같다.
    // 턴마다 바뀌는 머리말은 앞부분 캐시를 깨서 매번 프롬프트를 처음부터 다시 읽게 한다.
    CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
    // 모델을 메모리에 올리고 긴 프롬프트를 읽는 동안 끊기지 않게 넉넉히 잡는다.
    API_TIMEOUT_MS: '3000000',
    // 실제 크기를 알려 줘야 컨텍스트가 넘치기 전에 대화가 줄어든다.
    ...(input.contextWindow ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(input.contextWindow) } : {}),
  },
  useAutoModeDuringPlan: false,
  // 언어 서버가 붙는 순간 도구 목록이 바뀌어 역시 캐시가 깨진다.
  permissions: { deny: ['LSP'] },
});

const defaultFetchJson = async (url: string, apiKey: string): Promise<unknown> => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
  });
  if (response.status === 401 || response.status === 403) {
    throw new AppError('The local server rejected the API key.', {
      code: 'LOCAL_ENDPOINT_API_KEY_REQUIRED',
      // 401 로 답하면 화면이 앱 로그인이 풀린 것으로 안다.
      statusCode: 400,
    });
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
};

/** API 키가 들어가는 파일이라 본인만 읽을 수 있게 둔다. */
const defaultWriteSettings = async (configDir: string, settings: Record<string, unknown>): Promise<void> => {
  const filePath = path.join(configDir, 'settings.json');
  await mkdir(configDir, { recursive: true });
  await writeFile(filePath, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  // `mode` 는 새로 만들 때만 듣는다.
  await chmod(filePath, 0o600);
};

/** 목록에서 대화에 쓸 수 있는 모델만 남긴다. oMLX 는 임베딩·음성 모델도 함께 준다. */
const readModelOption = (entry: unknown): LocalModelOption | null => {
  if (!entry || typeof entry !== 'object') return null;
  const { id, model_type: type, max_model_len: length, anthropic_family_tier: tier } = entry as Record<string, unknown>;
  if (typeof id !== 'string' || !id.trim()) return null;
  if (typeof type === 'string' && type !== 'llm' && type !== 'vlm') return null;
  // oMLX 가 Claude Desktop 용으로 덧붙이는 별명. 같은 모델이 두 번 보인다.
  if (tier) return null;
  return { id, contextWindow: readPositiveInteger(length) };
};

/** 이 계정이 로컬 모델이면 무엇에 연결됐는지 읽는다. 로그인 계정이면 null. */
export function readClaudeLocalModel(
  configDir: string | null | undefined,
  homesDir = LOCAL_HOMES_DIR,
): ClaudeLocalModel | null {
  if (!configDir || path.dirname(configDir) !== homesDir) return null;
  try {
    const { env } = JSON.parse(readFileSync(path.join(configDir, 'settings.json'), 'utf8')) as { env?: Record<string, unknown> };
    const model = env?.ANTHROPIC_MODEL;
    const baseUrl = env?.ANTHROPIC_BASE_URL;
    if (typeof model !== 'string' || typeof baseUrl !== 'string') return null;
    return {
      server: serverOfHome(configDir),
      baseUrl,
      model,
      contextWindow: readPositiveInteger(env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS),
    };
  } catch {
    return null;
  }
}

const defaultLabelOf = (server: LocalServerKind, model: string): string => `${LOCAL_SERVERS[server].name} · ${model}`;

/** 크기(`35B`, `E4B`, `8x7B`). 이름은 여기까지면 알아볼 수 있다. */
const MODEL_SIZE = /^(?:e|\d+x)?\d+(?:\.\d+)?[bm]$/i;
/** 크기가 이름에 없을 때, 여기서부터는 변환·압축 방식이라 이름이 아니다. */
const MODEL_BUILD_DETAIL = /^(?:latest|instruct|chat|it|mlx|gguf|dwq|mtp|\d+bit|[a-z]?q\d\w*|b?f\d+|fp\d+)$/i;

/** 긴 모델 이름을 대화 상대 이름으로 줄인다 (`Qwen4-35B-A3B-oQ4e-mtp` → `Qwen4 35B`, `gemma4:12b` → `Gemma4 12B`). */
export function shortenModelName(model: string): string {
  const words: string[] = [];
  for (const word of (model.split('/').pop() ?? model).split(/[-_:\s]+/).filter(Boolean)) {
    if (MODEL_SIZE.test(word)) {
      words.push(word.replace(/[a-wyz]/gi, (letter) => letter.toUpperCase()));
      break;
    }
    if (words.length > 0 && MODEL_BUILD_DETAIL.test(word)) break;
    words.push(word);
  }
  const name = words.join(' ').replace(/^gpt oss\b/i, 'GPT-OSS').replace(/^deepseek\b/i, 'DeepSeek');
  return name ? name[0].toUpperCase() + name.slice(1) : model;
}

/** 화면에 보일 이름. 사용자가 계정 이름을 바꿨으면 그것, 아니면 줄인 모델 이름. */
export function nameLocalModel(account: ClaudeAccount, local: ClaudeLocalModel): string {
  return account.label === defaultLabelOf(local.server, local.model) ? shortenModelName(local.model) : account.label;
}

/**
 * 이 계정으로 도는 대화의 상대가 로컬 모델이면 그 이름. 로그인 계정이면 null. 로컬 모델도
 * provider 는 `claude` 라, projects·rooms·websocket 모듈이 세션과 참가자를 화면에 내줄 때
 * 이것으로 구별해 준다.
 */
function describeLocalModel(accountId: string | null | undefined): SessionLocalModel | null {
  const account = claudeAccountService.resolveAccount(accountId);
  const local = readClaudeLocalModel(account?.configDir);
  return account && local ? { accountId: account.id, name: nameLocalModel(account, local), model: local.model } : null;
}

/** 세션·참가자 응답에 펼쳐 넣는 칸. 로컬 모델이 아니면 칸 자체가 없다. */
export function localModelField(accountId: string | null | undefined): { localModel?: SessionLocalModel } {
  const localModel = describeLocalModel(accountId);
  return localModel ? { localModel } : {};
}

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
    /** OpenAI 호환 `/v1/models` 로 설치된 모델을 읽는다 (oMLX·Ollama·llama.cpp 공통). */
    async listModels(input: { server?: unknown; baseUrl?: unknown; apiKey?: unknown }): Promise<{
      baseUrl: string;
      models: LocalModelOption[];
    }> {
      const server = readServerKind(input.server);
      const baseUrl = normalizeBaseUrl(input.baseUrl, server);
      let payload: unknown;
      try {
        payload = await fetchJson(`${baseUrl}/v1/models`, readApiKey(input.apiKey));
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(`Cannot reach ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`, {
          code: 'LOCAL_ENDPOINT_UNREACHABLE',
          statusCode: 502,
        });
      }

      const data = (payload as { data?: unknown })?.data;
      const models = Array.isArray(data)
        ? data.map(readModelOption).filter((option): option is LocalModelOption => option !== null)
        : [];
      if (server === 'llamacpp' && models.some((option) => option.contextWindow === null)) {
        const contextWindow = await fetchJson(`${baseUrl}/props`, readApiKey(input.apiKey))
          .then(readLlamaCppContext, () => null);
        return { baseUrl, models: models.map((option) => ({ ...option, contextWindow: option.contextWindow ?? contextWindow })) };
      }
      return { baseUrl, models };
    },

    /** 그 모델 전용 Claude 집을 만들고 계정으로 등록한다. 같은 모델을 다시 연결하면 설정만 새로 쓴다. */
    async connect(input: {
      server?: unknown;
      baseUrl?: unknown;
      model?: unknown;
      apiKey?: unknown;
      contextWindow?: unknown;
      label?: unknown;
    }): Promise<ClaudeAccount> {
      const server = readServerKind(input.server);
      const baseUrl = normalizeBaseUrl(input.baseUrl, server);
      const model = typeof input.model === 'string' ? input.model.trim() : '';
      if (!model) {
        throw new AppError('model is required.', { code: 'LOCAL_ENDPOINT_MODEL_REQUIRED', statusCode: 400 });
      }

      const configDir = path.join(homesDir, `${LOCAL_SERVERS[server].homePrefix}${slugify(model)}`);
      await writeSettings(configDir, buildLocalEndpointSettings({
        server,
        baseUrl,
        model,
        apiKey: readApiKey(input.apiKey),
        contextWindow: readPositiveInteger(input.contextWindow),
      }));

      const existing = listAccounts().find((account) => account.configDir === configDir);
      if (existing) {
        return existing;
      }

      const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : defaultLabelOf(server, model);
      return addAccount({ label, configDir });
    },
  };
}

export const claudeLocalEndpointService = createClaudeLocalEndpointService();
