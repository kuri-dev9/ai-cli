import express, { type Request, type Response } from 'express';

import { claudeAccountService } from '@/modules/providers/services/claude-account.service.js';
import { claudeLocalEndpointService, nameLocalModel, readClaudeLocalModel } from '@/modules/providers/services/claude-local-endpoint.service.js';
import { localModelInstructionsService } from '@/modules/providers/services/local-model-instructions.service.js';
import { claudeRateLimitService } from '@/modules/providers/services/claude-rate-limit.service.js';
import { codexRateLimitService } from '@/modules/providers/services/codex-rate-limit.service.js';
import { claudeUsageService } from '@/modules/providers/services/claude-usage.service.js';
import { providerAuthService } from '@/modules/providers/services/provider-auth.service.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { mcpConnectionTestService } from '@/modules/providers/services/mcp-connection-test.service.js';
import { mcpManageService } from '@/modules/providers/services/mcp-manage.service.js';
import { providerMcpService } from '@/modules/providers/services/mcp.service.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { providerRuntimeService } from '@/modules/providers/services/provider-runtime.service.js';
import { providerTokenUsageService } from '@/modules/providers/services/provider-token-usage.service.js';
import { skillLibraryService } from '@/modules/providers/services/skill-library.service.js';
import { providerSkillsService } from '@/modules/providers/services/skills.service.js';
import { sessionConversationsSearchService } from '@/modules/providers/services/session-conversations-search.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import type {
  CustomProviderModelInput,
  LLMProvider,
  McpScope,
  McpTransport,
  ProviderSkillCreateFile,
  ProviderSkillCreateInput,
  UpsertProviderMcpServerInput,
} from '@/shared/types.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

const router = express.Router();

const readPathParam = (value: unknown, name: string): string => {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }

  throw new AppError(`${name} path parameter is invalid.`, {
    code: 'INVALID_PATH_PARAMETER',
    statusCode: 400,
  });
};

const normalizeProviderParam = (value: unknown): string =>
  readPathParam(value, 'provider').trim().toLowerCase();

const SESSION_ID_PATTERN = /^[a-zA-Z0-9._-]{1,120}$/;

const parseSessionId = (value: unknown): string => {
  const sessionId = readPathParam(value, 'sessionId').trim();
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new AppError('Invalid sessionId.', {
      code: 'INVALID_SESSION_ID',
      statusCode: 400,
    });
  }

  return sessionId;
};

const readOptionalQueryString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const parseOptionalBooleanQuery = (value: unknown, name: string): boolean | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const normalized = readOptionalQueryString(value);
  if (!normalized) {
    return undefined;
  }

  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }

  throw new AppError(`${name} must be "true" or "false".`, {
    code: 'INVALID_QUERY_PARAMETER',
    statusCode: 400,
  });
};

const parseMcpScope = (value: unknown): McpScope | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const normalized = readOptionalQueryString(value);
  if (!normalized) {
    return undefined;
  }

  if (normalized === 'user' || normalized === 'local' || normalized === 'project') {
    return normalized;
  }

  throw new AppError(`Unsupported MCP scope "${normalized}".`, {
    code: 'INVALID_MCP_SCOPE',
    statusCode: 400,
  });
};

const parseMcpTransport = (value: unknown): McpTransport => {
  const normalized = readOptionalQueryString(value);
  if (!normalized) {
    throw new AppError('transport is required.', {
      code: 'MCP_TRANSPORT_REQUIRED',
      statusCode: 400,
    });
  }

  if (normalized === 'stdio' || normalized === 'http' || normalized === 'sse') {
    return normalized;
  }

  throw new AppError(`Unsupported MCP transport "${normalized}".`, {
    code: 'INVALID_MCP_TRANSPORT',
    statusCode: 400,
  });
};

const parseMcpUpsertPayload = (payload: unknown): UpsertProviderMcpServerInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const name = readOptionalQueryString(body.name);
  if (!name) {
    throw new AppError('name is required.', {
      code: 'MCP_NAME_REQUIRED',
      statusCode: 400,
    });
  }

  const transport = parseMcpTransport(body.transport);
  const scope = parseMcpScope(body.scope);
  const workspacePath = readOptionalQueryString(body.workspacePath);

  return {
    name,
    transport,
    scope,
    workspacePath,
    command: readOptionalQueryString(body.command),
    args: Array.isArray(body.args) ? body.args.filter((entry): entry is string => typeof entry === 'string') : undefined,
    env: typeof body.env === 'object' && body.env !== null
      ? Object.fromEntries(
        Object.entries(body.env as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
    cwd: readOptionalQueryString(body.cwd),
    url: readOptionalQueryString(body.url),
    headers: typeof body.headers === 'object' && body.headers !== null
      ? Object.fromEntries(
        Object.entries(body.headers as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
    envVars: Array.isArray(body.envVars)
      ? body.envVars.filter((entry): entry is string => typeof entry === 'string')
      : undefined,
    bearerTokenEnvVar: readOptionalQueryString(body.bearerTokenEnvVar),
    envHttpHeaders: typeof body.envHttpHeaders === 'object' && body.envHttpHeaders !== null
      ? Object.fromEntries(
        Object.entries(body.envHttpHeaders as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
  };
};

const readStringRecord = (value: unknown): Record<string, string> | undefined => (
  typeof value === 'object' && value !== null
    ? Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    )
    : undefined
);

/**
 * Builds the connection-test target from either the form's current values or a
 * server already on disk. The saved-server path exists so retesting an entry
 * never requires the user to retype a key the form only ever shows masked.
 */
const resolveMcpTestInput = async (
  provider: LLMProvider,
  payload: unknown,
): Promise<{ transport: McpTransport; url: string; headers?: Record<string, string> }> => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const url = readOptionalQueryString(body.url);
  if (url) {
    return {
      transport: parseMcpTransport(body.transport),
      url,
      headers: readStringRecord(body.headers),
    };
  }

  const name = readOptionalQueryString(body.name);
  if (!name) {
    throw new AppError('Either url or name is required.', {
      code: 'MCP_TEST_TARGET_REQUIRED',
      statusCode: 400,
    });
  }

  const scope = parseMcpScope(body.scope);
  const workspacePath = readOptionalQueryString(body.workspacePath);
  const servers = scope
    ? await providerMcpService.listProviderMcpServersForScope(provider, scope, { workspacePath })
    : Object.values(await providerMcpService.listProviderMcpServers(provider, { workspacePath })).flat();

  const server = servers.find((entry) => entry.name === name);
  if (!server) {
    throw new AppError(`MCP server "${name}" was not found.`, {
      code: 'MCP_SERVER_NOT_FOUND',
      statusCode: 404,
    });
  }

  if (!server.url) {
    throw new AppError(`MCP server "${name}" has no url to test.`, {
      code: 'MCP_TEST_UNSUPPORTED_TRANSPORT',
      statusCode: 400,
    });
  }

  return { transport: server.transport, url: server.url, headers: server.headers };
};

const parseProviderSkillCreatePayload = (payload: unknown): ProviderSkillCreateInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const rawEntries = Array.isArray(body.entries)
    ? body.entries
    : typeof body.content === 'string'
      ? [{
          content: body.content,
          directoryName: body.directoryName,
          fileName: body.fileName,
          files: body.files,
        }]
      : null;

  if (!rawEntries || rawEntries.length === 0) {
    throw new AppError('At least one skill entry is required.', {
      code: 'PROVIDER_SKILLS_REQUIRED',
      statusCode: 400,
    });
  }

  const entries = rawEntries.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new AppError(`Skill entry ${index + 1} must be an object.`, {
        code: 'INVALID_REQUEST_BODY',
        statusCode: 400,
      });
    }

    const record = entry as Record<string, unknown>;
    const content = typeof record.content === 'string' ? record.content : '';
    const directoryName = readOptionalQueryString(record.directoryName);
    const fileName = readOptionalQueryString(record.fileName);
    const rawFiles = record.files;

    if (!content.trim()) {
      throw new AppError(`Skill entry ${index + 1} must include markdown content.`, {
        code: 'PROVIDER_SKILL_CONTENT_REQUIRED',
        statusCode: 400,
      });
    }

    if (rawFiles !== undefined && !Array.isArray(rawFiles)) {
      throw new AppError(`Skill entry ${index + 1} files must be an array.`, {
        code: 'INVALID_REQUEST_BODY',
        statusCode: 400,
      });
    }

    const files: ProviderSkillCreateFile[] | undefined = rawFiles?.map((file, fileIndex) => {
      if (!file || typeof file !== 'object') {
        throw new AppError(`Skill entry ${index + 1} file ${fileIndex + 1} must be an object.`, {
          code: 'INVALID_REQUEST_BODY',
          statusCode: 400,
        });
      }

      const fileRecord = file as Record<string, unknown>;
      const relativePath = readOptionalQueryString(fileRecord.relativePath);
      const fileContent = typeof fileRecord.content === 'string' ? fileRecord.content : null;
      const encoding = fileRecord.encoding === 'utf8' || fileRecord.encoding === 'base64'
        ? fileRecord.encoding
        : null;

      if (!relativePath || fileContent === null || !encoding) {
        throw new AppError(
          `Skill entry ${index + 1} file ${fileIndex + 1} requires relativePath, content, and encoding.`,
          {
            code: 'INVALID_REQUEST_BODY',
            statusCode: 400,
          },
        );
      }

      return {
        relativePath,
        content: fileContent,
        encoding,
      };
    });

    return {
      content,
      directoryName,
      fileName,
      files,
    };
  });

  return { entries };
};

const parseProvider = (value: unknown): LLMProvider => {
  const normalized = normalizeProviderParam(value);
  if (
    normalized === 'claude'
    || normalized === 'codex'
    || normalized === 'cursor'
    || normalized === 'opencode'
  ) {
    return normalized;
  }

  throw new AppError(`Unsupported provider "${normalized}".`, {
    code: 'UNSUPPORTED_PROVIDER',
    statusCode: 400,
  });
};

/** Both fields are optional: an empty body forks the whole conversation. */
const parseSessionForkPayload = (payload: unknown): { upToAnchorId?: string; title?: string } => {
  if (payload === undefined || payload === null) {
    return {};
  }
  if (typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const upToAnchorId = typeof body.upToAnchorId === 'string' ? body.upToAnchorId.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';

  return {
    ...(upToAnchorId ? { upToAnchorId } : {}),
    ...(title ? { title } : {}),
  };
};

/** The target is named by project id, the same handle every project route uses. */
const parseSessionMovePayload = (payload: unknown): { projectId: string } => {
  const projectId = payload && typeof payload === 'object'
    ? (payload as Record<string, unknown>).projectId
    : undefined;
  if (typeof projectId !== 'string' || !projectId.trim()) {
    throw new AppError('projectId is required.', {
      code: 'PROJECT_ID_REQUIRED',
      statusCode: 400,
    });
  }
  return { projectId: projectId.trim() };
};

const parseSessionRenameSummary = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
  if (!summary) {
    throw new AppError('Summary is required.', {
      code: 'INVALID_SESSION_SUMMARY',
      statusCode: 400,
    });
  }

  if (summary.length > 500) {
    throw new AppError('Summary must not exceed 500 characters.', {
      code: 'INVALID_SESSION_SUMMARY',
      statusCode: 400,
    });
  }

  return summary;
};

const parseSessionSearchQuery = (value: unknown): string => {
  const query = readOptionalQueryString(value) ?? '';
  if (query.length < 2) {
    throw new AppError('Query must be at least 2 characters', {
      code: 'INVALID_SEARCH_QUERY',
      statusCode: 400,
    });
  }

  return query;
};

const parseSessionSearchLimit = (value: unknown): number => {
  const raw = readOptionalQueryString(value);
  if (!raw) {
    return 50;
  }

  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new AppError('limit must be a valid integer.', {
      code: 'INVALID_QUERY_PARAMETER',
      statusCode: 400,
    });
  }

  return Math.max(1, Math.min(parsed, 100));
};

const parseBoundedIntegerQuery = <T extends number | null>(
  value: unknown,
  name: string,
  fallback: T,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number | T => {
  const raw = readOptionalQueryString(value);
  if (raw === undefined) {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new AppError(`${name} must be an integer between ${minimum} and ${maximum}.`, {
      code: 'INVALID_QUERY_PARAMETER',
      statusCode: 400,
    });
  }

  return parsed;
};

/** `exclude` 로 받을 수 있는 폴더 수. 설정 화면에서 손으로 적는 목록이라 넉넉하다. */
const MAX_EXCLUDED_FOLDERS = 100;

/**
 * `?exclude=/a&exclude=/b` 를 폴더 목록으로 읽는다. 하나만 오면 Express 가
 * 문자열로, 여럿이면 배열로 넘긴다. 빈 값은 버리고, 정규화는 저장소가 한다.
 */
const parseExcludedFoldersQuery = (value: unknown): string[] => {
  const rawValues = Array.isArray(value) ? value : [value];
  const folders = rawValues
    .map((entry) => readOptionalQueryString(entry))
    .filter((entry): entry is string => entry !== undefined);

  if (folders.length > MAX_EXCLUDED_FOLDERS) {
    throw new AppError(`exclude accepts at most ${MAX_EXCLUDED_FOLDERS} folders.`, {
      code: 'INVALID_QUERY_PARAMETER',
      statusCode: 400,
    });
  }

  return folders;
};

const parseSessionModelPayload = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const model = readOptionalQueryString(body.model);
  if (!model) {
    throw new AppError('model is required.', {
      code: 'MODEL_REQUIRED',
      statusCode: 400,
    });
  }

  return model;
};

const parseSessionEffortPayload = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const effort = readOptionalQueryString(body.effort);
  if (!effort) {
    throw new AppError('effort is required.', {
      code: 'EFFORT_REQUIRED',
      statusCode: 400,
    });
  }

  if (effort.length > 32) {
    throw new AppError('effort must be 32 characters or fewer.', {
      code: 'INVALID_EFFORT',
      statusCode: 400,
    });
  }

  return effort;
};

const parseModelRecordId = (value: unknown): number => {
  const rawRecordId = readPathParam(value, 'recordId').trim();
  if (!/^\d+$/.test(rawRecordId)) {
    throw new AppError('recordId must be a positive integer.', {
      code: 'INVALID_MODEL_RECORD_ID',
      statusCode: 400,
    });
  }

  const recordId = Number.parseInt(rawRecordId, 10);
  if (!Number.isSafeInteger(recordId) || recordId < 1) {
    throw new AppError('recordId must be a positive integer.', {
      code: 'INVALID_MODEL_RECORD_ID',
      statusCode: 400,
    });
  }

  return recordId;
};

const parseCustomProviderModelPayload = (payload: unknown): CustomProviderModelInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const model = readOptionalQueryString(body.model);
  const id = readOptionalQueryString(body.id);
  if (!model) {
    throw new AppError('model is required.', {
      code: 'MODEL_NAME_REQUIRED',
      statusCode: 400,
    });
  }
  if (!id) {
    throw new AppError('id is required.', {
      code: 'MODEL_ID_REQUIRED',
      statusCode: 400,
    });
  }
  if (model.length > 80) {
    throw new AppError('model must be 80 characters or fewer.', {
      code: 'MODEL_NAME_TOO_LONG',
      statusCode: 400,
    });
  }
  if (id.length > 200 || /\s/.test(id)) {
    throw new AppError('id must be 200 characters or fewer and cannot contain whitespace.', {
      code: 'INVALID_MODEL_ID',
      statusCode: 400,
    });
  }

  return { model, id };
};

router.get(
  '/:provider/auth/status',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const status = await providerAuthService.getProviderAuthStatus(provider);
    res.json(createApiSuccessResponse(status));
  }),
);

router.get(
  '/:provider/models',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const models = await providerModelsService.getProviderModels(provider);
    res.json(createApiSuccessResponse({ provider, models }));
  }),
);

router.post(
  '/:provider/models',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const input = parseCustomProviderModelPayload(req.body);
    const result = await providerModelsService.createCustomModel(provider, input);
    res.status(201).json(createApiSuccessResponse({ provider, ...result }));
  }),
);

router.patch(
  '/:provider/models/:recordId',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const recordId = parseModelRecordId(req.params.recordId);
    const input = parseCustomProviderModelPayload(req.body);
    const result = await providerModelsService.updateCustomModel(provider, recordId, input);
    res.json(createApiSuccessResponse({ provider, ...result }));
  }),
);

router.delete(
  '/:provider/models/:recordId',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const recordId = parseModelRecordId(req.params.recordId);
    const result = await providerModelsService.deleteCustomModel(provider, recordId);
    res.json(createApiSuccessResponse({ provider, ...result }));
  }),
);

/**
 * Reports which model one session is using. `requestedModel` lets the client
 * pass the default it would otherwise send, so a session that has not been
 * sent on yet resolves to that instead of the catalog default.
 */
router.get(
  '/:provider/sessions/:sessionId/active-model',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    const requestedModel = readOptionalQueryString(req.query.requestedModel);
    const result = await providerModelsService.resolveSessionModel(provider, {
      sessionId,
      requestedModel,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/:provider/sessions/:sessionId/active-model',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    const model = parseSessionModelPayload(req.body);
    const stored = providerModelsService.setSessionModel(provider, sessionId, model);
    // A session row only exists once the gateway has allocated one. Report the
    // selection back either way so the client can hold it until the first send.
    res.json(createApiSuccessResponse(
      stored ?? { provider, sessionId, model, effort: null, source: 'session' as const },
    ));
  }),
);

/** Records the reasoning-effort choice for one app session. */
router.post(
  '/:provider/sessions/:sessionId/active-effort',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    const effort = parseSessionEffortPayload(req.body);
    const stored = providerModelsService.setSessionEffort(provider, sessionId, effort);
    // Mirror active-model behavior for a composer that picked an effort just
    // before the session gateway created its row.
    res.json(createApiSuccessResponse(
      stored ?? { provider, sessionId, effort, source: 'session' as const },
    ));
  }),
);

// ----------------- Skills routes -----------------
const parseSkillCli = (value: unknown): 'claude' | 'codex' => {
  if (value === 'claude' || value === 'codex') {
    return value;
  }
  throw new AppError('provider 는 claude 또는 codex 여야 합니다.', { code: 'SKILL_PROVIDER_INVALID', statusCode: 400 });
};

const parseSkillId = (value: unknown): string => {
  const id = readOptionalQueryString(value);
  if (!id) {
    throw new AppError('스킬 id 가 필요합니다.', { code: 'SKILL_ID_REQUIRED', statusCode: 400 });
  }
  return id;
};

/** 설정 → 스킬 화면: 내가 만든 스킬과 CLI 에 딸려 온 스킬 전부. */
router.get(
  '/skills/library',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse(await skillLibraryService.list()));
  }),
);

router.post(
  '/skills/library',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { entries } = parseProviderSkillCreatePayload(body);
    const providers = (Array.isArray(body.providers) ? body.providers : []).map(parseSkillCli);
    const result = await skillLibraryService.create({
      entries,
      providers: [...new Set(providers)],
      folder: readOptionalQueryString(body.folder),
    });
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

router.get(
  '/skills/library/item',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse(await skillLibraryService.read(parseSkillId(req.query.id))));
  }),
);

router.put(
  '/skills/library/item',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const readText = (value: unknown) => (typeof value === 'string' ? value : '');
    const result = await skillLibraryService.update({
      id: parseSkillId(body.id),
      name: readText(body.name),
      description: readText(body.description),
      body: readText(body.body),
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.delete(
  '/skills/library/item',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse(await skillLibraryService.remove(parseSkillId(req.query.id))));
  }),
);

router.put(
  '/skills/library/everywhere',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    await skillLibraryService.setEverywhere({
      id: parseSkillId(body.id),
      provider: parseSkillCli(body.provider),
      enabled: body.enabled === true,
    });
    res.json(createApiSuccessResponse({}));
  }),
);

/** 채팅의 스킬 메뉴: 이 폴더에서 CLI 가 실제로 쓸 수 있는 스킬. */
router.get(
  '/:provider/skills/usable',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const workspacePath = readOptionalQueryString(req.query.workspacePath);
    const skills = await skillLibraryService.listUsable(provider, workspacePath);
    res.json(createApiSuccessResponse({ provider, skills }));
  }),
);

router.get(
  '/:provider/skills',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const workspacePath = readOptionalQueryString(req.query.workspacePath);
    const skills = await providerSkillsService.listProviderSkills(provider, { workspacePath });
    res.json(createApiSuccessResponse({ provider, skills }));
  }),
);

router.post(
  '/:provider/skills',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const input = parseProviderSkillCreatePayload(req.body);
    const skills = await providerSkillsService.addProviderSkills(provider, input);
    res.json(createApiSuccessResponse({ provider, skills }));
  }),
);

router.delete(
  '/:provider/skills/:directoryName',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const result = await providerSkillsService.removeProviderSkill(provider, {
      directoryName: readPathParam(req.params.directoryName, 'directoryName'),
    });
    res.json(createApiSuccessResponse(result));
  }),
);

// ----------------- MCP routes -----------------
router.get(
  '/:provider/mcp/servers',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const workspacePath = readOptionalQueryString(req.query.workspacePath);
    const scope = parseMcpScope(req.query.scope);

    if (scope) {
      const servers = await providerMcpService.listProviderMcpServersForScope(provider, scope, { workspacePath });
      res.json(createApiSuccessResponse({ provider, scope, servers }));
      return;
    }

    const groupedServers = await providerMcpService.listProviderMcpServers(provider, { workspacePath });
    res.json(createApiSuccessResponse({ provider, scopes: groupedServers }));
  }),
);

router.post(
  '/:provider/mcp/servers',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const payload = parseMcpUpsertPayload(req.body);
    const server = await providerMcpService.upsertProviderMcpServer(provider, payload);
    res.status(201).json(createApiSuccessResponse({ server }));
  }),
);

router.delete(
  '/:provider/mcp/servers/:name',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const scope = parseMcpScope(req.query.scope);
    const workspacePath = readOptionalQueryString(req.query.workspacePath);
    const result = await providerMcpService.removeProviderMcpServer(provider, {
      name: readPathParam(req.params.name, 'name'),
      scope,
      workspacePath,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

/**
 * Probes an http/sse MCP server with a real `initialize` handshake so the form
 * can tell a missing auth header from an unreachable host, instead of leaving
 * the user with whatever downstream error the CLI produces at session start.
 *
 * Accepts either the form's current values (`transport`/`url`/`headers`) or a
 * server already saved for this provider (`name` plus optional
 * `scope`/`workspacePath`), so the list view can retest without retyping keys.
 */
router.post(
  '/:provider/mcp/test',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const input = await resolveMcpTestInput(provider, req.body);
    const result = await mcpConnectionTestService.testConnection(input);
    res.json(createApiSuccessResponse({ provider, result }));
  }),
);

/** 관리 규격(docs/local/mcp-manage-api.md)을 지원하는 MCP 서버의 버전·상태·관리 화면 주소. */
router.get(
  '/mcp/managed',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ servers: await mcpManageService.listManagedServers() }));
  }),
);

router.post(
  '/mcp/managed/:action',
  asyncHandler(async (req: Request, res: Response) => {
    const { action } = req.params;
    const id = readOptionalQueryString((req.body as { id?: unknown } | undefined)?.id);
    if ((action !== 'update' && action !== 'restart') || !id) {
      throw new AppError('id 와 작업(update 또는 restart)이 필요합니다', {
        code: 'INVALID_MCP_MANAGE_REQUEST',
        statusCode: 400,
      });
    }
    await mcpManageService.runAction(id, action);
    res.status(202).json(createApiSuccessResponse({}));
  }),
);

router.post(
  '/mcp/servers/global',
  asyncHandler(async (req: Request, res: Response) => {
    const payload = parseMcpUpsertPayload(req.body);
    if (payload.scope === 'local') {
      throw new AppError('Global MCP add supports only "user" or "project" scopes.', {
        code: 'INVALID_GLOBAL_MCP_SCOPE',
        statusCode: 400,
      });
    }

    const results = await providerMcpService.addMcpServerToAllProviders({
      ...payload,
      scope: payload.scope === 'user' ? 'user' : 'project',
    });
    res.status(201).json(createApiSuccessResponse({ results }));
  }),
);

router.get(
  '/capabilities',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse({
      providers: providerCapabilitiesService.listAllProviderCapabilities(),
    }));
  }),
);

router.get(
  '/:provider/capabilities',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    res.json(createApiSuccessResponse(
      providerCapabilitiesService.getProviderCapabilities(provider),
    ));
  }),
);

/**
 * Subscription usage windows (session / weekly limits).
 *
 * 프로바이더마다 값이 오는 길이 다르다. Claude 는 계정에 직접 묻고, 막히면 CLI 에게
 * `/usage` 를 물어보고, 그마저 안 되면 실행 중에 흘러온 이벤트를 쌓아 둔 것을 읽는다.
 * Codex 는 그때그때 ChatGPT 백엔드에 물어본다. 한도라는 것이 없는 CLI 는
 * `supported: false` 로 답해, 화면이 오류 대신 사유를 말하게 한다.
 */
router.get(
  '/:provider/rate-limits',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);

    if (provider === 'claude') {
      // 지금 읽어 온 값이 있으면 그것이 낫다 — 창이 전부 오고 사용률도 붙는다.
      // (서비스가 계정 직접 조회 → CLI `/usage` 순으로 시도하고 source 를 붙여 준다.)
      // 어느 길로도 못 읽었을 때만 실행 중에 주워 담아 둔 이벤트로 물러선다.
      const live = await claudeUsageService.getSnapshot();
      const snapshot = live.windows.length > 0
        ? { ...live, source: live.source ?? ('live' as const) }
        : { ...claudeRateLimitService.getSnapshot(), source: 'events' as const };

      res.json(createApiSuccessResponse({ supported: true, ...snapshot }));
      return;
    }

    if (provider === 'codex') {
      res.json(createApiSuccessResponse({
        ...await codexRateLimitService.getSnapshot(),
        source: 'live' as const,
      }));
      return;
    }

    res.json(createApiSuccessResponse({ supported: false, windows: [] }));
  }),
);

/** 둘 다 선택: 빈 문자열은 `CLAUDE_CONFIG_DIR` 미설정(기본 `~/.claude`)으로 본다. */
const parseClaudeAccountCreatePayload = (payload: unknown): { label: string; configDir: string | null } => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  const configDir = typeof body.configDir === 'string' ? body.configDir.trim() : '';
  if (!label) {
    throw new AppError('label is required.', {
      code: 'CLAUDE_ACCOUNT_LABEL_REQUIRED',
      statusCode: 400,
    });
  }

  return { label, configDir: configDir || null };
};

/** 수정은 둘 다 선택 — 준 칸만 바꾼다. `configDir` 는 빈 문자열이면 명시적으로 기본값(null)으로 되돌린다. */
const parseClaudeAccountUpdatePayload = (payload: unknown): { label?: string; configDir?: string | null } => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const changes: { label?: string; configDir?: string | null } = {};
  if (typeof body.label === 'string') {
    changes.label = body.label;
  }
  if (typeof body.configDir === 'string') {
    changes.configDir = body.configDir.trim() || null;
  }
  return changes;
};

router.get(
  '/claude/accounts',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse(claudeAccountService.listAccounts().map((account) => {
      const local = readClaudeLocalModel(account.configDir);
      return { ...account, local: local && { ...local, name: nameLocalModel(account, local) } };
    })));
  }),
);

router.post(
  '/claude/accounts',
  asyncHandler(async (req: Request, res: Response) => {
    const input = parseClaudeAccountCreatePayload(req.body);
    const account = claudeAccountService.addAccount(input);
    res.status(201).json(createApiSuccessResponse(account));
  }),
);

/** 로컬 Anthropic 호환 서버(oMLX·Ollama)에 설치된 모델 목록. API 키가 주소에 남지 않게 POST 로 받는다. */
router.post(
  '/claude/local-endpoint/models',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse(await claudeLocalEndpointService.listModels(req.body ?? {})));
  }),
);

/** 고른 로컬 모델 전용 Claude 집을 만들어 계정으로 등록한다. */
router.post(
  '/claude/local-endpoint/accounts',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const account = await claudeLocalEndpointService.connect(body);
    res.status(201).json(createApiSuccessResponse(account));
  }),
);

/** 로컬 모델이 대화마다 읽는 기본 지침. 범위(공통·서버·계정 id)마다 하나씩이다. */
router.get(
  '/claude/local-endpoint/instructions',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse(localModelInstructionsService.readAll()));
  }),
);

router.put(
  '/claude/local-endpoint/instructions',
  asyncHandler(async (req: Request, res: Response) => {
    res.json(createApiSuccessResponse(await localModelInstructionsService.write(req.body ?? {})));
  }),
);

router.patch(
  '/claude/accounts/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const id = readPathParam(req.params.id, 'id');
    const changes = parseClaudeAccountUpdatePayload(req.body);
    const account = claudeAccountService.updateAccount(id, changes);
    res.json(createApiSuccessResponse(account));
  }),
);

router.delete(
  '/claude/accounts/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const id = readPathParam(req.params.id, 'id');
    claudeAccountService.removeAccount(id);
    res.json(createApiSuccessResponse({ id }));
  }),
);

router.get(
  '/claude/accounts/:id/usage',
  asyncHandler(async (req: Request, res: Response) => {
    const id = readPathParam(req.params.id, 'id');
    const account = claudeAccountService.resolveAccount(id);
    if (!account) {
      throw new AppError('Account not found.', { code: 'CLAUDE_ACCOUNT_NOT_FOUND', statusCode: 404 });
    }
    const snapshot = await claudeUsageService.getSnapshot(account.configDir);
    res.json(createApiSuccessResponse({ supported: true, ...snapshot }));
  }),
);

// ----------------- Session routes -----------------
/**
 * Session gateway entry point: allocates the stable app-facing session id for
 * a brand-new chat. The frontend must call this before the first `chat.send`
 * so the session id in the URL, the store, and the websocket all agree from
 * the very first message — there is no client-visible session-id handoff.
 */
router.post(
  '/sessions',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const provider = parseProvider(body.provider);
    const projectPath = typeof body.projectPath === 'string' ? body.projectPath : '';
    const initialMessage = typeof body.initialMessage === 'string' ? body.initialMessage : '';
    const result = sessionsService.createAppSession(provider, projectPath, initialMessage);
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

router.get(
  '/sessions/running',
  asyncHandler(async (_req: Request, res: Response) => {
    // 요청 내용(명령·파일 본문)은 싣지 않는다. 몇 초마다 읽는 목록이고, 내용은 그 대화를
    // 구독할 때 받는다.
    const sessions = sessionsService.listRunningSessions().map((session) => ({
      ...session,
      pendingApprovals: providerRuntimeService
        .getPendingApprovalsForSession(session.sessionId)
        .map((approval) => {
          const { requestId, toolName } = approval as { requestId: string; toolName: string };
          return { requestId, toolName };
        }),
    }));
    res.json(createApiSuccessResponse({ sessions }));
  }),
);

router.get(
  '/sessions/recent',
  asyncHandler(async (req: Request, res: Response) => {
    const limit = parseBoundedIntegerQuery(req.query.limit, 'limit', 40, 1, 100);
    const offset = parseBoundedIntegerQuery(req.query.offset, 'offset', 0, 0);
    const excludedFolders = parseExcludedFoldersQuery(req.query.exclude);
    const page = sessionsService.listRecentSessions(limit, offset, excludedFolders);
    res.json(createApiSuccessResponse(page));
  }),
);

router.get(
  '/sessions/pinned',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse({ sessions: sessionsService.listPinnedSessions() }));
  }),
);

router.put(
  '/sessions/:sessionId/pin',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const isPinned: unknown = req.body?.isPinned;
    if (typeof isPinned !== 'boolean') {
      throw new AppError('isPinned must be a boolean.', { code: 'INVALID_SESSION_PIN', statusCode: 400 });
    }
    res.json(createApiSuccessResponse(sessionsService.setSessionPinned(sessionId, isPinned)));
  }),
);

router.get(
  '/sessions/archived',
  asyncHandler(async (_req: Request, res: Response) => {
    const sessions = sessionsService.listArchivedSessions();
    res.json(createApiSuccessResponse({ sessions }));
  }),
);

router.get(
  '/sessions/:sessionId/provider-id',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const providerSessionId = sessionsService.getProviderSessionId(sessionId);
    res.json(createApiSuccessResponse({ sessionId: providerSessionId }));
  }),
);

router.get(
  '/sessions/:sessionId/token-usage',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const result = await providerTokenUsageService.getSessionTokenUsage(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

// 세션 설정 — 자동 대화 줄이기 기준. 이름과 프로젝트는 각자의 라우트로 고친다.
router.get(
  '/sessions/:sessionId/settings',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    res.json(createApiSuccessResponse(sessionsService.getSessionSettings(sessionId)));
  }),
);

router.patch(
  '/sessions/:sessionId/settings',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const result = sessionsService.updateSessionSettings(sessionId, {
      autoCompactEveryTurns: body.autoCompactEveryTurns,
      autoCompactTokens: body.autoCompactTokens,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

// Must stay registered after the static and session-specific routes so their
// literals never match the generic `:sessionId` parameter.
router.get(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const result = sessionsService.getSessionDetailsById(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.delete(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const force = parseOptionalBooleanQuery(req.query.force, 'force') ?? false;
    const deletedFromDisk = parseOptionalBooleanQuery(req.query.deletedFromDisk, 'deletedFromDisk') ?? force;
    const result = await sessionsService.deleteOrArchiveSessionById(sessionId, {
      force,
      deletedFromDisk,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/sessions/:sessionId/restore',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const result = sessionsService.restoreSessionById(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/sessions/:sessionId/fork',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const result = await sessionsService.forkSessionById(sessionId, parseSessionForkPayload(req.body));
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/sessions/:sessionId/move',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const { projectId } = parseSessionMovePayload(req.body);
    const result = await sessionsService.moveSessionToProject(sessionId, projectId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.put(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const summary = parseSessionRenameSummary(req.body);
    const result = sessionsService.renameSessionById(sessionId, summary);
    res.json(createApiSuccessResponse(result));
  }),
);

router.get(
  '/sessions/:sessionId/messages',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    const limit = parseBoundedIntegerQuery(req.query.limit, 'limit', null, 0);
    const offset = parseBoundedIntegerQuery(req.query.offset, 'offset', 0, 0);

    const result = await sessionsService.fetchHistory(sessionId, {
      limit,
      offset,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.get('/search/sessions', asyncHandler(async (req: Request, res: Response) => {
  const query = parseSessionSearchQuery(req.query.q);
  const limit = parseSessionSearchLimit(req.query.limit);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let closed = false;
  const abortController = new AbortController();
  req.on('close', () => {
    closed = true;
    abortController.abort();
  });

  try {
    await sessionConversationsSearchService.search({
      query,
      limit,
      signal: abortController.signal,
      onTitleResults: (titleResults) => {
        if (!closed) {
          res.write(`event: title-results\ndata: ${JSON.stringify({ titleResults })}\n\n`);
        }
      },
      onProgress: ({ projectResult, totalMatches, scannedProjects, totalProjects }) => {
        if (closed) {
          return;
        }

        if (projectResult) {
          res.write(`event: result\ndata: ${JSON.stringify({ projectResult, totalMatches, scannedProjects, totalProjects })}\n\n`);
          return;
        }

        res.write(`event: progress\ndata: ${JSON.stringify({ totalMatches, scannedProjects, totalProjects })}\n\n`);
      },
    });

    if (!closed) {
      res.write('event: done\ndata: {}\n\n');
    }
  } catch (error) {
    console.error('Error searching conversations:', error);
    if (!closed) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: 'Search failed' })}\n\n`);
    }
  } finally {
    if (!closed) {
      res.end();
    }
  }
}));

export default router;
