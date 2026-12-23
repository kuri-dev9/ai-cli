import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';

//----------------- HTTP RESPONSE SHAPES ------------
/**
 * Canonical success envelope used by backend APIs that return a structured payload.
 *
 * Use this for route handlers that need a stable `success/data` shape so frontend
 * consumers can parse responses consistently across endpoints.
 */
export type ApiSuccessShape<TData = unknown> = {
  success: true;
  data: TData;
};

/**
 * Generic plain-object record used when parsing loosely typed JSON payloads.
 *
 * Use this only after runtime shape checks, not as a replacement for validated
 * domain models.
 */
export type AnyRecord = Record<string, any>;

// ---------------------------
//----------------- WEBSOCKET TRANSPORT TYPES ------------
/**
 * Minimal websocket client contract used by backend broadcaster services.
 *
 * Any transport object added to `connectedClients` must implement these two
 * members so shared services can safely send JSON strings and check whether the
 * socket is still open before broadcasting.
 */
export type RealtimeClientConnection = {
  readyState: number;
  send(data: string): void;
};

/**
 * Authenticated user payload attached to websocket upgrade requests.
 *
 * Platform and OSS auth flows currently use either `id` or `userId`; both are
 * represented here so websocket handlers can resolve a stable writer user id.
 */
export type AuthenticatedWebSocketUser = {
  id?: string | number;
  userId?: string | number;
  username?: string;
  [key: string]: unknown;
};

/**
 * HTTP upgrade request shape after websocket authentication succeeds.
 *
 * `verifyClient` populates `request.user` with the authenticated payload, and
 * downstream websocket handlers rely on this extended request type.
 */
export type AuthenticatedWebSocketRequest = IncomingMessage & {
  user?: AuthenticatedWebSocketUser;
};

// ---------------------------
//----------------- PROVIDER MESSAGE MODEL ------------
/**
 * Providers supported by the unified server runtime.
 *
 * Use this as the source of truth whenever a function or payload needs to identify
 * a specific LLM integration.
 */
export type LLMProvider = 'claude' | 'codex' | 'cursor' | 'opencode';

/**
 * One selectable model row in a provider model catalog.
 */
export type ProviderModelOption = {
  value: string;
  label: string;
  description?: string;
  /** Stable SQLite row id used only by model-management actions. */
  recordId?: number;
  /** True for user-created rows; false for immutable CloudCLI defaults. */
  isCustom?: boolean;
  effort?: {
    default?: string;
    values: {
      value: string;
      description?: string;
    }[];
  };
};

/**
 * Provider model catalog returned by `GET /api/providers/:provider/models`.
 */
export type ProviderModelsDefinition = {
  OPTIONS: ProviderModelOption[];
  DEFAULT: string;
};

/**
 * One persisted custom-model row in the provider model library.
 *
 * Provider modules use this shape at the database boundary. Predefined models
 * never use this type because they remain source-controlled in provider
 * adapters. `modelId` is sent to the provider runtime, while `model` is the
 * user-supplied display name shown in pickers.
 */
export type CustomProviderModelRecord = {
  recordId: number;
  provider: LLMProvider;
  modelId: string;
  model: string;
  sortOrder: number;
};

/**
 * User-editable values accepted when creating or changing a custom model.
 *
 * `id` must be the exact provider-facing model identifier and cannot contain
 * whitespace. `model` is a concise display name. The provider is supplied by
 * the route path so a row can never be moved across providers accidentally.
 */
export type CustomProviderModelInput = {
  id: string;
  model: string;
};

// ---------------------------
//----------------- PROVIDER ACTIVE MODEL TYPES ------------
/**
 * Provider-neutral result for the model that is actively driving a session or
 * provider runtime at the time of lookup.
 *
 * `model` must always be populated. Provider adapters should use the
 * provider-specific lookup method requested by the caller, and only fall back
 * to the provider catalog `DEFAULT` value when the active model cannot be read.
 */
export type ProviderCurrentActiveModel = {
  model: string;
};

/**
 * Where a resolved session model came from.
 *
 * `session` means the app has recorded a model for this session (the user
 * picked one, or the session has been sent on at least once) and that value is
 * authoritative. `provider` means the session predates any app-recorded model
 * and the value was read back from the provider's own session state — the case
 * for sessions started directly in a provider CLI. `default` means neither was
 * available and the catalog default is standing in.
 *
 * Routes surface this so the frontend can tell a real selection apart from a
 * placeholder without re-deriving the precedence chain.
 */
export type ProviderSessionModelSource = 'session' | 'provider' | 'default';

/**
 * The model one session runs with, its persisted reasoning effort when one has
 * been recorded, and where the model answer came from.
 *
 * Returned by `providerModelsService.resolveSessionModel` and used by the
 * `/models`, `/cost` and `/status` commands, the active-model route, and the
 * composer's model picker so every surface agrees on one answer.
 */
export type ProviderSessionModel = {
  provider: LLMProvider;
  sessionId: string | null;
  model: string;
  /** NULL means this session has not recorded an effort choice yet. */
  effort: string | null;
  source: ProviderSessionModelSource;
};

/**
 * Message/event variants emitted by provider adapters and normalized transports.
 *
 * Keep this union in sync with event kinds produced by provider session adapters.
 */
export type MessageKind =
  | 'text'
  | 'tool_use'
  | 'tool_result'
  | 'thinking'
  | 'stream_delta'
  | 'stream_end'
  | 'error'
  | 'complete'
  | 'status'
  | 'permission_request'
  | 'permission_resolved'
  | 'permission_cancelled'
  | 'session_created'
  | 'history_truncated'
  | 'task_notification';

/**
 * Event kinds added by the chat gateway layer on top of provider message kinds.
 *
 * These are app-level realtime events (subscription acks, sidebar deltas,
 * project loading progress, protocol failures) that are not produced by any
 * provider adapter. Together with `MessageKind` they form the complete set of
 * `kind` values a websocket client can receive, so the frontend only ever
 * needs one kind-based switch.
 */
export type GatewayEventKind =
  | 'chat_subscribed'
  /** 소켓 없이 시작된 턴의 실행 여부. 자세한 사정은 run-state-broadcast.service 참고. */
  | 'run_state'
  /** 어느 대화에선가 답을 기다리는 요청이 생기거나 없어졌다. 목록은 `/sessions/running` 에 있다. */
  | 'approvals_changed'
  | 'session_upserted'
  | 'loading_progress'
  | 'protocol_error';

/**
 * Complete set of `kind` values emitted to websocket clients.
 *
 * Every server-to-client websocket frame carries a `kind` from this union.
 * Provider runtimes emit `MessageKind` values; gateway services emit
 * `GatewayEventKind` values.
 */
export type ServerEventKind = MessageKind | GatewayEventKind;

/** The owning project as it appears inside a `session_upserted` delta. */
export type SessionUpsertedProject = {
  projectId: string;
  path: string;
  fullPath: string;
  displayName: string;
  isStarred: boolean;
};

/**
 * 대화 상대가 로컬 모델일 때 세션·룸 참가자에 붙는 정보. `name` 은 화면에 보일 이름,
 * `model` 은 로컬 서버가 쓰는 이름 그대로라 아이콘을 고르는 데 쓴다.
 */
export type SessionLocalModel = { accountId: string; name: string; model: string };

/**
 * The `session_upserted` sidebar delta, built only by
 * `modules/websocket/services/session-upsert-broadcast.service.ts`.
 *
 * Typed rather than assembled as an untyped object literal because the payload
 * used to be built in two places and silently drifted apart: one copy set
 * `providerSessionId` and the other did not, and nothing could detect it.
 *
 * `providerSessionId` is how a client recognises that a row it is currently
 * showing has been merged into its canonical app-session row, so it is always
 * present — `null` only while the provider has not reported an id yet.
 */
export type SessionUpsertedEvent = {
  kind: 'session_upserted';
  sessionId: string;
  providerSessionId: string | null;
  provider: LLMProvider;
  session: {
    id: string;
    /** 로컬 모델과의 대화. provider 는 `claude` 다. */
    localModel?: SessionLocalModel;
    summary: string;
    messageCount: number;
    lastActivity: string;
    /** 사이드바에 고정한 대화인지. */
    isPinned: boolean;
    /** 이 대화를 갈라 낸 원래 대화의 앱 id. 포크가 아니면 null. */
    forkedFromSessionId: string | null;
    /** 프로젝트 트리에 붙일 조상 대화. 페이지에는 들어가지 않는다. */
    forkAncestors: SessionForkAncestor[];
  };
  project: SessionUpsertedProject | null;
  timestamp: string;
};

//----------------- SESSION FORK TREE ------------

/**
 * 사이드바 프로젝트 트리가 페이지 밖의 부모 대화까지 이어 그리도록 함께 내려 주는
 * 조상 대화 요약. Database 모듈이 만들고 Projects·WebSocket·Providers 모듈이
 * 세션 요약에 싣는다.
 *
 * - id 는 앱 세션 id 다.
 * - 같은 프로젝트·같은 provider 이고 보관되지 않은 조상만 담는다. "다른 프로젝트로
 *   옮기기"가 안에서는 다른 프로젝트로의 포크라서, 프로젝트가 다른 부모는 끊는다.
 * - 프로젝트 세션 페이지의 행이 아니므로 페이지 offset·total 에 세지 않는다.
 */
export type SessionForkAncestor = {
  id: string;
  provider: LLMProvider;
  summary: string;
  lastActivity: string;
  forkedFromSessionId: string | null;
};

// ---------------------------

/**
 * Provider-neutral message envelope used in REST responses and realtime channels.
 *
 * Every provider-specific message must be converted into this shape before being
 * emitted outside provider-specific modules.
 */
export type NormalizedMessage = {
  id: string;
  /**
   * The provider's own identifier for the transcript row this message came
   * from, when the provider has stable per-row identity (today: Claude's
   * `uuid`). It is what "edit this message" and "fork from here" address, so it
   * has to survive a reload — never a value this app synthesized.
   */
  transcriptAnchorId?: string;
  sessionId: string;
  timestamp: string;
  provider: LLMProvider;
  kind: MessageKind;
  /**
   * Monotonic per-run sequence number assigned by the chat run registry when a
   * live event is forwarded to the websocket. History messages loaded over
   * REST do not carry it. Clients use it with `chat.subscribe` to replay only
   * the live events they missed across websocket reconnects.
   */
  seq?: number;
  role?: 'user' | 'assistant';
  content?: string;
  /**
   * 이 메시지가 앱 바깥에서 들어왔을 때의 통로. 브라우저에서 친 메시지에는
   * 없다. 기록을 나중에 볼 때 밖에서 급히 시킨 것인지 구분하려고 붙인다.
   */
  source?: 'telegram' | 'share';
  /**
   * Optional display-oriented metadata used by providers that need to expose
   * richer transcript artifacts without introducing a brand-new message kind.
   *
   * Current Claude usage:
   * - local slash commands expose parsed command fields
   * - compact summaries are flagged so the UI can treat them differently later
   */
  displayText?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  images?: unknown;
  /** Non-image files attached to a user turn after provider history normalization. */
  files?: unknown;
  toolName?: string;
  toolInput?: unknown;
  toolId?: string;
  toolResult?: {
    content?: string;
    isError?: boolean;
    toolUseResult?: unknown;
  };
  isError?: boolean;
  text?: string;
  tokens?: number;
  canInterrupt?: boolean;
  requestId?: string;
  input?: unknown;
  context?: unknown;
  reason?: string;
  newSessionId?: string;
  status?: string;
  summary?: string;
  tokenBudget?: unknown;
  /**
   * Timeline of everything a subagent did, attached to the `tool_use` that
   * spawned it. Present for Claude `Agent`/`Task` calls and Codex
   * `spawn_agent` calls; absent for every other tool.
   */
  subagentTools?: SubagentActivity[];
  /** Identity and lifecycle of the subagent this `tool_use` spawned. */
  subagent?: SubagentInfo;
  /** Stored memory the reply drew on, when the provider reports it. */
  memoryCitations?: MemoryCitation[];
  toolUseResult?: unknown;
  sequence?: number;
  rowid?: number;
  [key: string]: unknown;
};

/**
 * One stored memory an assistant reply drew on.
 *
 * Codex appends these to a reply that used its memory files, naming the file
 * and line range it read plus a short note on what it took from there. The
 * transcript shows them as a footnote so a memory-derived claim is traceable
 * rather than arriving as an unattributed assertion.
 */
export type MemoryCitation = {
  /** File and line range that was read, e.g. `MEMORY.md:137-142`. */
  source: string;
  /** What the reply took from that range, when the provider states it. */
  note?: string;
};

/**
 * One entry in a subagent's recorded timeline.
 *
 * Providers store a subagent's work in a separate transcript (Claude:
 * `<session>/subagents/agent-<id>.jsonl`; Codex: a sibling rollout keyed by
 * `agent_thread_id`). Both are flattened into this shape so the transcript can
 * replay a subagent's run with the same renderers the main thread uses.
 *
 * `kind` decides which fields matter: `tool` uses the tool fields, `text` and
 * `thinking` use `content`. Consumers must not assume tool fields exist on the
 * text kinds.
 */
export type SubagentActivity = {
  kind: 'tool' | 'text' | 'thinking';
  timestamp?: string;
  /** Tool-call identity; only set when `kind` is `tool`. */
  toolId?: string;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: { content?: string; isError?: boolean } | null;
  /** Message body; only set when `kind` is `text` or `thinking`. */
  content?: string;
};

/**
 * Identity and lifecycle of one spawned subagent, normalized across providers.
 *
 * `status` is `running` until the call that spawned the agent resolves. After
 * that it is whatever the provider reported — Claude's task notification
 * carries one — and `completed` when the provider reported nothing. A failed
 * tool call *inside* the agent is not a failed agent, so it is never inferred
 * from the transcript.
 */
export type SubagentInfo = {
  /** Provider-native agent id — Claude `agentId`, Codex `agent_thread_id`. */
  id: string;
  /** Human-facing label: Claude's agent type, or Codex's assigned nickname. */
  name?: string;
  /** Agent type/preset when the provider records one (Claude `agentType`). */
  type?: string;
  /** One-line task summary shown in the collapsed header. */
  description?: string;
  status: 'running' | 'completed' | 'failed';
  /** Model the subagent ran on, when the provider records it. */
  model?: string;
  /**
   * How many activities the agent actually recorded. It exceeds
   * `subagentTools.length` when a long run was truncated for transport, which
   * lets the UI say so instead of silently showing a partial timeline.
   */
  activityCount?: number;
};

/**
 * Output gateway shared by WebSocket and SSE provider runs.
 *
 * Runtime adapters only depend on this structural surface, which keeps them
 * independent from the transport that ultimately delivers normalized events.
 */
export type ProviderRuntimeWriter = {
  send(data: unknown): void;
  setSessionId?(sessionId: string): void;
  userId?: string | number | null;
  isWebSocketWriter?: boolean;
  isSSEStreamWriter?: boolean;
};

export type ProviderPermissionDecision = {
  allow: boolean;
  updatedInput?: unknown;
  message?: string;
  rememberEntry?: unknown;
};

export type ProviderRuntimePermissionGateway = {
  resolve(requestId: string, decision: ProviderPermissionDecision): void;
  listPending(sessionId: string): unknown[];
};

/**
 * Provider-scoped application capabilities supplied to a runtime for one run.
 *
 * Keeping these lookups outside concrete SDK/CLI adapters prevents the
 * adapters from importing services that resolve back through providerRegistry.
 */
export type ProviderRuntimeContext = {
  resolveProviderSessionId(sessionId: string | null | undefined): string | null;
  resolveResumeModel(
    sessionId: string | undefined,
    requestedModel?: string | null,
  ): Promise<string | undefined>;
  getProviderModels(): Promise<ProviderModelsDefinition>;
  normalizeMessage(raw: unknown, sessionId: string | null): NormalizedMessage[];
  isProviderInstalled(): Promise<boolean>;
  /**
   * SDK `query()` 대신 쓸 함수. 테스트가 CLI 없이 정해 둔 스트림으로 실행을 몰 때만 넣는다.
   * 넣지 않으면 런타임은 SDK 의 `query()` 를 그대로 쓴다. 반환값은 비동기 반복자이면서
   * `interrupt()` 를 가진 SDK Query 와 같은 모양이어야 한다.
   */
  createQuery?(params: { prompt: AsyncIterable<unknown>; options: AnyRecord }): AsyncIterable<AnyRecord> & {
    interrupt(): Promise<void>;
  };
};

export type ProviderRunFunction = (
  command: string,
  options: AnyRecord,
  writer: ProviderRuntimeWriter,
) => Promise<unknown>;

/**
 * Shared options used to fetch historical provider messages.
 *
 * Consumers should pass provider-specific lookup hints (`projectPath`) only
 * when the selected provider requires them.
 *
 * `providerSessionId` is the provider-native session id from the sessions
 * index (transcript file name / provider database key). Provider adapters
 * must use it — never the app-facing session id they were called with — when
 * matching transcript rows on disk, because app-created sessions use an
 * app-allocated id that the provider has never seen.
 */
export type FetchHistoryOptions = {
  projectPath?: string;
  limit?: number | null;
  offset?: number;
  providerSessionId?: string;
};

/**
 * Standardized response payload returned from provider history readers.
 *
 * Use this as the contract for APIs that return paginated conversation history.
 */
export type FetchHistoryResult = {
  messages: NormalizedMessage[];
  total: number;
  hasMore: boolean;
  offset: number;
  limit: number | null;
  tokenUsage?: unknown;
};

// ---------------------------
//----------------- PROVIDER SKILL TYPES ------------
/**
 * Scope where a provider skill definition was discovered.
 *
 * Provider skill adapters should use this to describe the origin of each
 * skill markdown file without leaking provider-specific folder names into route
 * contracts. `repo` is used for Codex repository lookup locations, while
 * `project` is used for providers that treat workspace-local skills as project
 * scoped.
 */
export type ProviderSkillScope = 'user' | 'project' | 'plugin' | 'repo' | 'admin' | 'system';

/**
 * Shared input accepted by provider skill listing operations.
 *
 * Routes pass `workspacePath` when a caller wants project/repository skills for
 * a specific folder. Providers should fall back to the backend process cwd when
 * this option is omitted.
 */
export type ProviderSkillListOptions = {
  workspacePath?: string;
};

/**
 * One supporting file bundled with an uploaded provider skill.
 *
 * `relativePath` is resolved below the installed skill directory and must never
 * be absolute or contain traversal segments. Text files may use `utf8`; binary
 * scripts and assets should use `base64` so JSON transport does not corrupt
 * their bytes.
 */
export type ProviderSkillCreateFile = {
  relativePath: string;
  content: string;
  encoding: 'utf8' | 'base64';
};

/**
 * One skill markdown payload submitted for provider-managed installation.
 *
 * `content` is the raw markdown body that will be written to `SKILL.md`.
 * `directoryName` lets callers control the target folder name explicitly when
 * they want stable filesystem paths that differ from the markdown front matter
 * `name` field. `fileName` is optional upload metadata used only as a final
 * fallback when no directory name or front matter name is present. `files`
 * carries scripts, references, and other files from a complete skill folder.
 */
export type ProviderSkillCreateEntry = {
  content: string;
  directoryName?: string;
  fileName?: string;
  files?: ProviderSkillCreateFile[];
};

/**
 * Shared input accepted by provider skill creation operations.
 *
 * The service layer batches multiple skill definitions in one request. Each
 * entry can contain only markdown or a complete skill folder.
 */
export type ProviderSkillCreateInput = {
  entries: ProviderSkillCreateEntry[];
};

export type ProviderSkillRemoveInput = {
  directoryName: string;
};

/**
 * Normalized skill record returned by provider skill adapters.
 *
 * The `command` value is the exact invocation text the selected provider expects
 * for this skill. Claude plugin skills use a namespaced command such as
 * `/plugin-name:skill-name`, while Codex skills use the `$skill-name` form.
 * `sourcePath` points to the skill markdown file that produced the record so
 * callers can distinguish duplicate skill names across scopes.
 */
export type ProviderSkill = {
  provider: LLMProvider;
  name: string;
  description: string;
  command: string;
  scope: ProviderSkillScope;
  sourcePath: string;
  pluginName?: string;
  pluginId?: string;
};

/**
 * Internal source descriptor consumed by shared provider skill discovery logic.
 *
 * Concrete provider adapters build these records from their native lookup rules.
 * The shared skills provider then scans `rootDir` for child skill markdown files
 * and uses `commandForSkill` or `commandPrefix` to produce the provider-specific
 * invocation command. Set `recursive` only when a provider stores skills under
 * arbitrary nested folders below the source root.
 */
export type ProviderSkillSource = {
  scope: ProviderSkillScope;
  rootDir: string;
  recursive?: boolean;
  commandPrefix?: '/' | '$';
  commandForSkill?: (skillName: string) => string;
  pluginName?: string;
  pluginId?: string;
};

// ---------------------------
//----------------- SHARED ERROR TYPES ------------
/**
 * Optional metadata used when constructing application-level errors.
 *
 * `statusCode` should reflect the HTTP response status, while `code` identifies
 * the stable machine-readable error category.
 */
export type AppErrorOptions = {
  code?: string;
  statusCode?: number;
  details?: unknown;
};

// ---------------------------
//----------------- MCP TYPES ------------
/**
 * Scope where an MCP server definition is stored and resolved.
 *
 * `user` is global for a user account, `local` is provider-local, and `project`
 * is tied to a specific project path.
 */
export type McpScope = 'user' | 'local' | 'project';

/**
 * Transport protocol used by an MCP server definition.
 */
export type McpTransport = 'stdio' | 'http' | 'sse';

/**
 * Normalized MCP server model exposed to frontend and route handlers.
 *
 * Provider adapters should map provider-native config to this structure before
 * returning results.
 */
export type ProviderMcpServer = {
  provider: LLMProvider;
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: Record<string, string>;
};

/**
 * Payload for create/update MCP server operations.
 *
 * Routes and services should accept this type, validate it, and then persist it
 * through provider-specific MCP repositories.
 */
export type UpsertProviderMcpServerInput = {
  name: string;
  scope?: McpScope;
  transport: McpTransport;
  workspacePath?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: Record<string, string>;
};

// ---------------------------
//----------------- PROVIDER AUTH TYPES ------------
/**
 * Authentication status result returned by provider health checks.
 *
 * This shape is consumed by settings/status endpoints to report installation and
 * credential state for each provider.
 */
export type ProviderAuthStatus = {
  installed: boolean;
  provider: LLMProvider;
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error?: string;
};

// ---------------------------
//----------------- SHARED DATABASE CREDENTIAL TYPES ------------
/**
 * Safe credential view returned by credential listing APIs.
 *
 * This intentionally excludes the raw credential secret while still exposing
 * metadata needed for UI rendering and management operations.
 */
export type CredentialPublicRow = {
  id: number;
  credential_name: string;
  credential_type: string;
  description: string | null;
  created_at: string;
  is_active: number;
};

/**
 * Result returned after creating a credential record.
 *
 * Use this return shape when callers need the created id and display metadata,
 * but must never receive the stored secret value.
 */
export type CreateCredentialResult = {
  id: number | bigint;
  credentialName: string;
  credentialType: string;
};

// ---------------------------
//----------------- PROJECT PERSISTENCE TYPES ------------
/**
 * Canonical project row shape returned by the projects repository.
 *
 * Use this type whenever backend services need to pass around one database
 * project record without leaking raw SQL row typing across modules.
 */
export type ProjectRepositoryRow = {
  project_id: string;
  project_path: string;
  custom_project_name: string | null;
  isStarred: number;
  isArchived: number;
};

/**
 * Result category returned by `projectsDb.createProjectPath`.
 *
 * `created` means a fresh row was inserted, `reactivated_archived` means an
 * existing archived path was accepted and updated, and `active_conflict` means
 * an already-active path blocked project creation.
 */
export type CreateProjectPathOutcome =
  | 'created'
  | 'reactivated_archived'
  | 'active_conflict';

/**
 * Structured result returned by project-path upsert operations.
 *
 * Services should use this result to decide whether a request succeeded,
 * should return a conflict, or needs follow-up retrieval of row metadata.
 */
export type CreateProjectPathResult = {
  outcome: CreateProjectPathOutcome;
  project: ProjectRepositoryRow | null;
};

/**
 * Validation result for user-supplied workspace/project paths.
 *
 * `resolvedPath` is present only when validation succeeds. `error` is present
 * only when validation fails and is suitable for user-facing diagnostics.
 */
export type WorkspacePathValidationResult = {
  valid: boolean;
  resolvedPath?: string;
  error?: string;
};

// ---------------------------
//----------------- GIT WORKTREE MANAGEMENT ------------
/**
 * Captured output of one completed `git` invocation.
 *
 * Returned by `GitCommandRunner` implementations so worktree services can read
 * both streams without caring about process plumbing.
 */
export type GitCommandResult = {
  stdout: string;
  stderr: string;
};

/**
 * Executes `git <args>` inside `cwd` and resolves with the captured output.
 *
 * All worktree services receive their git access through this contract so
 * tests can inject a fake runner instead of spawning real processes. The
 * promise must reject (with `stderr` attached when available) on a non-zero
 * exit code.
 */
export type GitCommandRunner = (args: string[], cwd: string) => Promise<GitCommandResult>;

/**
 * One entry parsed from `git worktree list --porcelain`.
 *
 * This is the raw repository-level view (path/HEAD/branch/flags) before any
 * enrichment with project links or ahead/behind counts. `branch` is null for
 * detached-HEAD worktrees.
 */
export type WorktreePorcelainEntry = {
  path: string;
  headSha: string | null;
  branch: string | null;
  isDetached: boolean;
  isLocked: boolean;
  isPrunable: boolean;
};

/**
 * Fully enriched worktree row served to the UI.
 *
 * Extends the porcelain entry with everything the Worktrees panel renders:
 * dirty-file count, ahead/behind relative to the base branch (the branch
 * checked out in the main worktree), last-commit metadata, and the CloudCLI
 * project row linked to the worktree directory (if one was registered).
 */
export type WorktreeDescriptor = {
  path: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
  isCurrent: boolean;
  isLocked: boolean;
  isDetached: boolean;
  changedFileCount: number;
  ahead: number;
  behind: number;
  lastCommitSubject: string | null;
  lastCommitDate: string | null;
  linkedProjectId: string | null;
  linkedProjectArchived: boolean;
};

/**
 * Response payload of `GET /api/worktrees`.
 *
 * `baseBranch` is the branch checked out in the main worktree — the merge
 * target offered by the UI. `worktrees` always lists the main worktree first.
 */
export type WorktreeListResult = {
  repositoryRoot: string;
  baseBranch: string | null;
  worktrees: WorktreeDescriptor[];
};

// ---------------------------
//----------------- WORKTREE SERVICE INPUTS AND RESULTS ------------
/**
 * Input accepted by the worktree-listing workflow.
 *
 * `projectPath` may point at the main checkout or any linked worktree. The
 * service uses Git to resolve the complete repository-level worktree list.
 */
export type ListWorktreesInput = {
  projectPath: string;
};

/**
 * Input accepted when creating a linked Git worktree.
 *
 * `branch` is checked out when it already exists, otherwise it is created from
 * `baseBranch`. When `baseBranch` is omitted, the main worktree branch is used.
 */
export type CreateWorktreeInput = {
  projectPath: string;
  branch: string;
  baseBranch?: string | null;
};

/**
 * Result of successfully creating a linked Git worktree.
 *
 * `createdBranch` distinguishes a new branch from an existing branch checkout,
 * allowing API clients to accurately describe what Git changed.
 */
export type CreateWorktreeResult = {
  worktreePath: string;
  branch: string;
  createdBranch: boolean;
};

/**
 * Result of atomically creating and registering a worktree for project use.
 *
 * The Worktrees application service compensates the Git creation if project
 * registration fails, so routes only receive this shape after both steps pass.
 */
export type CreateAndOpenWorktreeResult = CreateWorktreeResult & {
  project: WorktreeProjectView;
};

/**
 * Input accepted when registering an existing worktree as a CloudCLI project.
 *
 * The service verifies that `worktreePath` belongs to the repository containing
 * `projectPath` before it creates or restores any project record.
 */
export type OpenWorktreeInput = {
  projectPath: string;
  worktreePath: string;
};

/**
 * Project view returned after a worktree is opened in CloudCLI.
 *
 * This deliberately mirrors the project-selection payload used by the Projects
 * module so the frontend can switch to the worktree without another lookup.
 */
export type WorktreeProjectView = {
  projectId: string;
  path: string;
  fullPath: string;
  displayName: string;
  isStarred: boolean;
  sessions: [];
  sessionMeta: { hasMore: false; total: 0 };
};

/**
 * Input accepted when removing a linked Git worktree.
 *
 * `force` permits removal with local changes. `deleteBranch` requests
 * best-effort branch cleanup after the worktree directory is removed.
 */
export type RemoveWorktreeInput = {
  projectPath: string;
  worktreePath: string;
  force?: boolean;
  deleteBranch?: boolean;
};

/**
 * Result of removing a linked Git worktree.
 *
 * `archivalError` reports best-effort project archival failure after Git has
 * already removed the worktree, allowing callers to represent partial success.
 */
export type RemoveWorktreeResult = {
  removedPath: string;
  branch: string | null;
  branchDeleted: boolean;
  archivedProjectId: string | null;
  archivalError: string | null;
};

/**
 * Input accepted when merging a linked worktree into the main worktree branch.
 *
 * The service verifies both worktrees are clean, supports squash and regular
 * merges, and may remove the source worktree after a successful merge.
 */
export type MergeWorktreeInput = {
  projectPath: string;
  worktreePath: string;
  squash?: boolean;
  message?: string | null;
  removeAfterMerge?: boolean;
};

/**
 * Result of a completed worktree merge.
 *
 * `removedWorktree` is populated only when post-merge removal succeeds.
 * `cleanupError` reports failed optional removal without misrepresenting the
 * already-completed merge as a failure.
 */
export type MergeWorktreeResult = {
  mergedBranch: string;
  targetBranch: string;
  squash: boolean;
  removedWorktree: RemoveWorktreeResult | null;
  cleanupError: string | null;
};

// ---------------------------
//----------------- WORKTREE MODULE DEPENDENCY CONTRACTS ------------
/**
 * Filesystem capability required by the Worktrees module.
 *
 * Production wiring checks the real filesystem; unit tests provide a small
 * deterministic fake so worktree creation never touches developer directories.
 */
export type WorktreeFileSystem = {
  pathExists(candidatePath: string): Promise<boolean>;
};

/**
 * Project-management boundary consumed by Worktrees workflows.
 *
 * The Worktrees module uses this contract instead of importing Database or
 * Projects internals. Production adapters delegate through those modules'
 * `index.ts` barrels, while unit tests supply in-memory functions.
 */
export type WorktreeProjectGateway = {
  getProjectPathById(projectId: string): string | null;
  getProjectByPath(projectPath: string): ProjectRepositoryRow | null;
  createProject(input: {
    projectPath: string;
    customName: string;
  }): Promise<{
    outcome: 'created' | 'reactivated_archived';
    project: { projectId: string };
  }>;
  restoreProject(projectId: string): void | Promise<void>;
  archiveProject(projectId: string): void | Promise<void>;
};

/**
 * Complete application-service surface used by the Worktrees HTTP router.
 *
 * Routes parse transport values and call these functions; they do not import
 * repositories, filesystem adapters, Git runners, or individual service files.
 */
export type WorktreeServices = {
  resolveProjectPath(projectId: string): string;
  list(input: ListWorktreesInput): Promise<WorktreeListResult>;
  create(input: CreateWorktreeInput): Promise<CreateWorktreeResult>;
  createAndOpen(input: CreateWorktreeInput): Promise<CreateAndOpenWorktreeResult>;
  open(input: OpenWorktreeInput): Promise<WorktreeProjectView>;
  merge(input: MergeWorktreeInput): Promise<MergeWorktreeResult>;
  remove(input: RemoveWorktreeInput): Promise<RemoveWorktreeResult>;
};

// ---------------------------
//----------------- FILE TREE MODULE CONTRACTS ------------
/**
 * One filesystem item returned by the File Tree API.
 *
 * The service populates metadata without following symlinks and recursively
 * attaches `children` only while the requested depth permits traversal. The
 * frontend uses the absolute `path` as the stable identifier for editor and
 * file-operation requests.
 */
export type FileTreeNode = {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  modified: string | null;
  permissions: string;
  permissionsRwx: string;
  isSymlink?: boolean;
  children?: FileTreeNode[];
};

/**
 * Minimal directory-entry shape required during File Tree traversal.
 *
 * Production adapts Node `Dirent` objects to this structural contract. Tests
 * provide small handwritten entries and therefore never read real directories.
 */
export type FileTreeDirectoryEntry = {
  name: string;
  isDirectory(): boolean;
};

/**
 * Minimal file-stat shape used for tree metadata and delete decisions.
 *
 * The numeric mode is converted to octal and rwx strings for the UI. `lstat`
 * supplies symlink state while `stat` is used when deciding file versus folder
 * deletion behavior.
 */
export type FileTreeStats = {
  size: number;
  mtime: Date;
  mode: number;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
};

/**
 * Complete filesystem capability injected into File Tree services.
 *
 * The production composition root delegates these operations to Node's fs
 * APIs. Unit tests provide deterministic path-keyed fakes so service tests
 * cannot inspect, write, rename, or delete developer files.
 */
export type FileTreeFileSystem = {
  access(candidatePath: string): Promise<void>;
  stat(candidatePath: string): Promise<FileTreeStats>;
  lstat(candidatePath: string): Promise<FileTreeStats>;
  // Streamed rather than returned as an array so a directory with millions of
  // children is abandoned at the entry limit instead of being materialized.
  openDirectory(directoryPath: string): AsyncIterable<FileTreeDirectoryEntry>;
  realpath(candidatePath: string): Promise<string>;
  readTextFile(filePath: string): Promise<string>;
  writeTextFile(filePath: string, content: string): Promise<void>;
  makeDirectory(directoryPath: string, recursive: boolean): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  removeDirectory(directoryPath: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
  copyFile(sourcePath: string, destinationPath: string): Promise<void>;
  // `start`/`end` are inclusive byte offsets so a ranged media request streams
  // only the slice the client asked for instead of the whole file.
  createReadStream(filePath: string, options?: { start?: number; end?: number }): Readable;
};

/**
 * Media transcoding boundary consumed by File Tree workflows.
 *
 * The converter is an external program, so it stays behind this contract: the
 * service never spawns a process itself, and a deployment without one simply
 * reports the capability as unavailable instead of failing a request.
 */
export type FileTreeMediaTranscoder = {
  /** Whether a converter can be run at all. */
  isAvailable(): Promise<boolean>;
  /** Writes `sourcePath` to `destinationPath` in the destination's format. */
  transcode(sourcePath: string, destinationPath: string): Promise<void>;
};

/**
 * 서버가 도는 컴퓨터의 파일 관리자(Finder 등)에서 위치를 여는 경계.
 *
 * 외부 프로그램을 띄우는 일이라 트랜스코더와 같이 이 계약 뒤에 둔다. 서비스는
 * 경로 검증만 하고 프로세스를 직접 띄우지 않는다.
 */
export type FileTreeFileRevealer = {
  /** 파일이면 상위 폴더를 열고 그 파일을 선택한다. 폴더면 그 폴더를 연다. */
  reveal(targetPath: string, isDirectory: boolean): Promise<void>;
};

/**
 * Project lookup boundary consumed by File Tree workflows.
 *
 * File Tree services resolve DB-assigned project ids through this contract and
 * never import the Database module or its repositories directly.
 */
export type FileTreeProjectGateway = {
  getProjectPathById(projectId: string): string | null | Promise<string | null>;
};

/**
 * Workspace validation boundary used by filesystem browsing and folder creation.
 *
 * The injected validator enforces the configured workspace root and resolves
 * symlinks before the File Tree service exposes or mutates paths.
 */
export type FileTreeWorkspaceGateway = {
  rootPath: string;
  validatePath(candidatePath: string): Promise<WorkspacePathValidationResult>;
  /**
   * 워크스페이스 밖이지만 읽기만 허용하는 폴더(시스템 임시 폴더 등).
   * 에이전트가 결과물을 `/tmp` 에 쓰는 일이 잦아 보기·재생·위치 열기만 허용한다.
   * 저장·삭제·이동은 여전히 워크스페이스·프로젝트 안에서만 된다.
   */
  readOnlyRoots?: readonly string[];
  /**
   * 채팅에 나온 `~/...` 경로를 펼칠 홈 폴더. 없으면 `os.homedir()`. 에이전트가
   * 말하는 `~` 는 워크스페이스 루트가 아니라 실제 홈이다.
   */
  homePath?: string;
};

/**
 * Uploaded-file record passed from the Multer transport adapter into the File
 * Tree service.
 *
 * Transport-specific field names are normalized so upload workflows do not
 * depend on Express or Multer types.
 */
export type FileTreeUploadedFile = {
  originalName: string;
  temporaryPath: string;
  size: number;
  mimeType: string;
};

/**
 * Logger boundary for expected File Tree diagnostics.
 *
 * Production delegates to the server console. Unit tests use no-op or captured
 * loggers and never patch the global console singleton.
 */
export type FileTreeLogger = {
  error(message: string, error?: unknown): void;
};

/**
 * Required production dependencies for the File Tree application service.
 *
 * Filesystem, project lookup, workspace policy, MIME detection, concurrency,
 * and logging are all explicit so service construction has no hidden process,
 * repository, or machine-wide defaults.
 */
export type FileTreeServiceDependencies = {
  fileSystem: FileTreeFileSystem;
  projects: FileTreeProjectGateway;
  workspace: FileTreeWorkspaceGateway;
  resolveMimeType(filePath: string): string;
  fileSystemConcurrency: number;
  logger: FileTreeLogger;
  /** Omitted where no converter is installed; conversion then reports itself unavailable. */
  transcoder?: FileTreeMediaTranscoder;
  /** 생략하면 파일 관리자 열기는 지원하지 않는다고 답한다. */
  revealer?: FileTreeFileRevealer;
};

/**
 * One opened workspace file, ready to be written to an HTTP response.
 *
 * `size` is the full file size on disk regardless of how much is streamed, and
 * `contentRange` is set only when the caller asked for a byte range — routes
 * use it to decide between a 200 and a 206 response.
 */
export type FileTreeOpenedFile = {
  contentType: string;
  stream: Readable;
  size: number;
  /** Last write time on disk, reported as `Last-Modified`. */
  modifiedAt: Date | null;
  contentRange: { start: number; end: number } | null;
};

/**
 * One playable file inside a configured media folder.
 *
 * `relativePath` is the display label: a library may nest a level or two, and
 * the bare filename alone would not say which subfolder a track came from.
 */
export type FileTreeMediaEntry = {
  name: string;
  path: string;
  relativePath: string;
  size: number;
  modifiedAt: string | null;
  contentType: string;
};

/**
 * Complete File Tree application-service surface consumed by HTTP routes.
 *
 * Routes parse transport inputs and call these methods; they never resolve
 * project repositories, validate filesystem ownership, or perform filesystem
 * mutations themselves.
 */
export type FileTreeServices = {
  browseWorkspace(inputPath: string | null): Promise<{
    path: string;
    suggestions: Array<{ path: string; name: string; type: 'directory' }>;
  }>;
  createWorkspaceFolder(folderPath: string): Promise<{ success: true; path: string }>;
  readTextFile(projectId: string, filePath: string): Promise<{ content: string; path: string }>;
  openFile(
    projectId: string,
    filePath: string,
    options?: { rangeHeader?: string | null },
  ): Promise<FileTreeOpenedFile>;
  /**
   * Opens one playable media file by absolute path for the in-app player,
   * without requiring it to live inside the open project. Containment is
   * enforced against the workspace root and the MIME type must be playable
   * audio or video, so this cannot read arbitrary files.
   */
  openMediaFile(
    filePath: string,
    options?: { rangeHeader?: string | null },
  ): Promise<FileTreeOpenedFile>;
  /**
   * Lists the playable files inside one configured media folder, newest first.
   * Containment is enforced against the workspace root and non-media files are
   * never reported, so this cannot be used to enumerate arbitrary directories.
   */
  listMediaFiles(folderPath: string): Promise<{ path: string; files: FileTreeMediaEntry[] }>;
  /** Deletes one playable file. Same containment and media-only rules as playback. */
  deleteMediaFile(filePath: string): Promise<{ success: true; path: string }>;
  /**
   * 내려받을 파일이나 폴더를 찾는다. 미디어 재생과 같은 범위(작업 루트, 읽기 전용 폴더)
   * 안에서만 찾고, 채팅에 나온 `~/…` 도 받는다.
   */
  resolveDownloadTarget(filePath: string): Promise<FileTreeDownloadTarget>;
  /**
   * Deletes one folder inside a media library, with everything under it. Same
   * containment rule as the file endpoints, and it refuses a folder holding
   * anything but playable media (OS litter aside), so the media panel cannot
   * be used to wipe out unrelated files.
   */
  deleteMediaFolder(folderPath: string): Promise<{ success: true; path: string }>;
  /**
   * Moves one playable file into another folder, renames it, or both. A null
   * folder keeps it where it is; a null name keeps the one it has. Refuses to
   * overwrite: the file being replaced is a take no undo would bring back.
   */
  moveMediaFile(
    filePath: string,
    targetFolderPath: string | null,
    newName?: string | null,
  ): Promise<{ success: true; path: string }>;
  /**
   * Writes a copy of one playable file in another format, leaving the original
   * alone. The destination folder and name are the caller's to choose — the
   * folder a file was generated into is often not one anybody browses to — and
   * default to beside the original under the same stem. Refuses to overwrite,
   * same as moving.
   */
  transcodeMediaFile(
    filePath: string,
    format: string,
    options?: { targetFolder?: string | null; name?: string | null },
  ): Promise<{ success: true; path: string }>;
  /** What the media endpoints can do here, so the UI offers only what works. */
  mediaCapabilities(): Promise<{ transcode: boolean; formats: string[] }>;
  /**
   * 서버 컴퓨터의 파일 관리자에서 파일 위치를 연다. 경로가 아직 없거나 이름만
   * 맞지 않으면 워크스페이스 안에서 가장 가까운 상위 폴더를 연다.
   */
  revealInFileManager(filePath: string): Promise<{ success: true; path: string }>;
  saveTextFile(projectId: string, filePath: string, content: string): Promise<{
    success: true;
    path: string;
    message: string;
  }>;
  listProjectFiles(
    projectId: string,
    options?: { respectGitignore: boolean },
  ): Promise<FileTreeNode[]>;
  createEntry(input: {
    projectId: string;
    parentPath: string;
    type: 'file' | 'directory';
    name: string;
  }): Promise<{ success: true; path: string; name: string; type: 'file' | 'directory'; message: string }>;
  renameEntry(input: { projectId: string; oldPath: string; newName: string }): Promise<{
    success: true;
    oldPath: string;
    newPath: string;
    newName: string;
    message: string;
  }>;
  deleteEntry(input: { projectId: string; targetPath: string }): Promise<{
    success: true;
    path: string;
    type: 'file' | 'directory';
    message: string;
  }>;
  storeUploadedFiles(input: {
    projectId: string;
    targetPath: string;
    relativePaths: string[];
    requestedFileCount: number;
    files: FileTreeUploadedFile[];
  }): Promise<{
    success: true;
    files: Array<{ name: string; path: string; size: number; mimeType: string }>;
    uploadedCount: number;
    requestedFileCount: number;
    targetPath: string;
    message: string;
  }>;
};

// ---------------------------
//----------------- VOICE MODULE CONTRACTS ------------
/**
 * Per-request voice settings parsed from authenticated HTTP headers.
 *
 * The Voice routes create this value from the optional `x-voice-*` headers and
 * pass it to the Voice service. Empty values mean "use the server-configured
 * default"; the backend base URL is intentionally absent because clients must
 * never control the server's outbound destination.
 */
export type VoiceRequestOverrides = {
  apiKey?: string;
  sttModel?: string;
  ttsModel?: string;
  ttsVoice?: string;
  ttsFormat?: string;
};

/**
 * Uploaded audio accepted by the Voice transcription service.
 *
 * Routes translate Multer's transport-specific file object into this minimal
 * shape so the service does not depend on Express or Multer types.
 */
export type VoiceAudioUpload = {
  bytes: Buffer;
  mimeType: string;
  fileName: string;
};

/**
 * Successful speech payload returned by the Voice service.
 *
 * The route copies `contentType` to the client response and pipes `body`
 * without buffering the complete synthesized audio in application memory.
 */
export type VoiceSpeechPayload = {
  contentType: string;
  body: ReadableStream<Uint8Array> | null;
};

/**
 * Explicit service result used by Voice routes instead of transport-aware
 * exceptions.
 *
 * Services return `ok: false` with the exact client status/message for expected
 * backend, validation, and timeout failures. Routes only translate the result
 * into HTTP output, while unexpected programming errors still reject normally.
 */
export type VoiceServiceResult<TValue> =
  | { ok: true; value: TValue }
  | { ok: false; status: number; error: string };

/**
 * Complete application-service surface consumed by the Voice HTTP router.
 *
 * The composition root supplies a concrete implementation with environment
 * configuration and an injected outbound HTTP adapter. Unit tests use the same
 * contract with handwritten fetch fakes and never patch global state.
 */
export type VoiceService = {
  getHealth(): { configured: boolean };
  transcribe(input: {
    audio: VoiceAudioUpload;
    overrides: VoiceRequestOverrides;
  }): Promise<VoiceServiceResult<{ text: string }>>;
  synthesizeSpeech(input: {
    text: string;
    overrides: VoiceRequestOverrides;
  }): Promise<VoiceServiceResult<VoiceSpeechPayload>>;
};

// ---------------------------
//----------------- CLI MODULE CONTRACTS ------------
/**
 * Output boundary used by the CLI and Sandbox services.
 *
 * Production wiring delegates to the real console. Unit tests collect these
 * calls in arrays, which keeps command assertions deterministic and avoids
 * monkey-patching the global console singleton.
 */
export type CliOutput = {
  log(message?: string): void;
  error(message?: string): void;
};

/**
 * Minimal synchronous filesystem surface shared by CLI status reporting and
 * sandbox workspace validation.
 *
 * The production composition root adapts Node's filesystem module. Tests supply
 * path-keyed fakes, so service tests never inspect or modify the real machine.
 */
export type CliFileSystem = {
  pathExists(filePath: string): boolean;
  getFileStats(filePath: string): { size: number; modifiedAt: Date };
};

/**
 * Mutable environment view owned by the CLI application.
 *
 * CLI options update this object before the server starts. Production passes
 * `process.env`; tests pass a plain record to verify option precedence without
 * changing process-wide environment state.
 */
export type CliEnvironment = Record<string, string | undefined>;

/**
 * Package metadata displayed by CLI help, status, version, and update commands.
 *
 * The composition root reads this once from the application package file and
 * injects only the fields the service needs.
 */
export type CliPackageMetadata = {
  version: string;
  homepage?: string;
  bugsUrl?: string;
};

/**
 * Executable CLI application returned by the CLI composition root.
 *
 * The thin executable entrypoint passes `process.argv` arguments to `run` and
 * copies the returned code to `process.exitCode`. Tests invoke the same method
 * directly with isolated dependencies.
 */
export type CliApplication = {
  run(argumentsList: string[]): Promise<number>;
};

/**
 * Sandbox command service consumed by the top-level CLI command dispatcher.
 *
 * Keeping this behind one required dependency lets CLI tests use a tiny fake,
 * while focused Sandbox tests exercise subprocess and filesystem behavior with
 * their own handwritten adapters.
 */
export type SandboxCommandService = {
  execute(argumentsList: string[]): Promise<number>;
};

/**
 * 구독 한도 구간 하나.
 *
 * `type` 은 `five_hour`, `seven_day` 같은 창 이름이고, 일부러 좁히지 않은 문자열이다.
 * 프로바이더가 새 창을 추가했을 때 여기서 떨구는 대신 화면까지 올려보낸다.
 */
export type ProviderRateLimitWindow = {
  type: string;
  status: 'allowed' | 'allowed_warning' | 'rejected' | null;
  /** 0..1. 프로바이더가 알려주지 않았으면 null. */
  utilization: number | null;
  /** 창이 초기화되는 시각(ISO). 알려주지 않았으면 null. */
  resetsAt: string | null;
  /** 이 값을 읽은 시각(ISO). 화면이 얼마나 묵은 값인지 말할 수 있게. */
  observedAt: string;
};

/** 한 프로바이더의 한도 현황. `supported: false` 는 한도를 보고하지 않는 CLI. */
export type ProviderRateLimitSnapshot = {
  supported: boolean;
  windows: ProviderRateLimitWindow[];
  /** 알 수 있는 프로바이더만. 예: Codex 의 `plus`. */
  planType?: string;
  /**
   * 값이 어디서 왔는지. `live` 는 계정에 직접 물어본 것, `cli` 는 CLI 에게
   * `/usage` 를 물어본 것, `events` 는 실행 중에 흘러온 이벤트를 쌓아 둔 것이다.
   * 앞의 둘은 요청할 때마다 새로 읽지만 `events` 는 대화를 돌려야 움직여서,
   * 화면이 갱신 시점을 다르게 설명해야 하므로 붙인다.
   */
  source?: 'live' | 'cli' | 'events';
};

// ---------------------------
//----------------- TEAM ROOM CONTRACTS ------------
/**
 * 룸 턴에 얼마나 허용할지. 텔레그램 턴과 같은 뜻이다 — `ask` 는 승인을 묻고,
 * `read` 는 읽기 도구만 자동 허용, `full` 은 묻지 않는다. 룸 화면이 지금 차례인
 * 참가자의 승인 요청을 띄우므로 기본은 `ask` 다.
 */
export type RoomPermissionMode = 'ask' | 'read' | 'full';

/**
 * 룸 참가자 한 명. 각자 실제 앱 세션 하나를 가진다. 같은 프로바이더·모델이라도
 * 역할이 다르면 별개의 참가자다. `isOrigin` 은 룸으로 바뀐 원래 대화,
 * `isHost` 는 방장이다.
 *
 * Rooms 모듈의 서비스·턴 엔진·프롬프트 빌더가 같이 쓰고, 그대로 화면에 내려간다.
 */
/**
 * 참가자가 룸에서 어떤 상태인지.
 *
 * - `active`: 상주. 차례가 돌아오고 의견에도 낀다. 호스트는 늘 이것이다.
 * - `standby`: 명단에만 있다. `@이름` 으로 불러야 온다.
 * - `summoned`: 불려 와 지금 일하는 중. 차례를 마치면 `standby` 로 돌아간다.
 */
export type RoomParticipantStatus = 'active' | 'standby' | 'summoned';

export type RoomParticipant = {
  participantId: string;
  roomId: string;
  /** 아직 한 번도 불리지 않은 명단 멤버는 null 이다. 처음 불릴 때 세션이 생긴다. */
  sessionId: string | null;
  provider: string;
  model: string | null;
  /** 세션이 생기기 전에 고른 추론 강도. 세션이 생긴 뒤에는 세션 쪽이 기준이다. */
  effort: string | null;
  /**
   * 세션이 생기기 전에 고른 등록된 Claude 계정(claude_accounts 의 id).
   * 세션이 생긴 뒤에는 세션 쪽이 기준이고, 다시 바꿀 수 없다.
   */
  claudeAccountId: string | null;
  /** 위 계정이 로컬 모델이다. provider 는 `claude` 라 화면이 이것으로 아이콘을 고른다. */
  localModel?: SessionLocalModel;
  /** `@이름` 으로 부르는 이름. 공백과 `@` 없이, 룸 안에서 겹치지 않는다. */
  displayName: string;
  roleName: string;
  /** 이 참가자가 무엇을 하는지. */
  rolePrompt: string;
  /** 어떤 말투와 태도로 하는지. 역할과 따로 두어 같은 역할도 다르게 말하게 한다. */
  persona: string;
  status: RoomParticipantStatus;
  position: number;
  /** 방장. 기본은 원래 대화의 참가자지만 다른 참가자에게 넘길 수 있다. */
  isHost: boolean;
  /** 룸으로 바뀐 원래 대화. 룸이 이 세션에 붙어 있어 빼거나 바꿀 수 없다. */
  isOrigin: boolean;
  /** 이 참가자의 차례에 쓰는 권한. 따로 정하지 않았으면 룸 설정과 같다. */
  permissionMode: RoomPermissionMode;
};

/**
 * 사용자가 룸 메시지에 붙인 파일 하나. 채팅 첨부와 같은 모양으로, 업로드
 * 저장소 안의 파일만 저장된다. 참가자 차례에 그대로 실려 넘어간다.
 */
export type RoomAttachment = {
  path: string;
  name?: string;
  mimeType?: string;
  size?: number;
};

/**
 * 룸 타임라인의 한 줄. `speaker` 는 `'user'` 이거나 참가자 id 다. 참가자의
 * 답이면 `sessionId` 가 그 답을 낸 세션이다.
 */
export type RoomMessage = {
  id: number;
  roomId: string;
  speaker: string;
  text: string;
  status: 'complete' | 'aborted' | 'error';
  sessionId: string | null;
  /** 사용자 메시지에 붙은 파일. 참가자 답에는 늘 비어 있다. */
  attachments: RoomAttachment[];
  /**
   * 참가자 답의 마지막 말(결론). `text` 는 작업 중에 남긴 말까지 다 이은
   * 것이라, 화면은 결론을 펼치고 나머지를 '작업 과정'으로 접는다. 사용자 글과
   * 예전 답은 null 이다.
   */
  finalText: string | null;
  /** 답이 남긴 넘김 표시. 화면이 답 끝에 "→ @이름" 이나 "완료"로 보여준다. */
  handoff: RoomMessageHandoff | null;
  /** 답의 종류. 사용자 글과 예전 답은 null 이다. */
  turnKind: RoomTurnKind | null;
  /** 맡은 일. 리더가 나눠 준 일을 한 답(`task`)에만 있다. */
  task: RoomTask | null;
  createdAt: string;
};

/**
 * 참가자 답의 종류.
 * - `reply`: 차례가 와서 한 보통의 답
 * - `plan`: 일을 나눠 맡긴 답(`[작업 @이름]` 줄이 있다)
 * - `task`: 맡은 일을 다른 참가자와 동시에 한 답
 * - `comment`: 다른 참가자의 답에 덧붙인 짧은 의견
 * - `summary`: 맡긴 일의 결과를 모아 정리한 리더의 답
 */
export type RoomTurnKind = 'reply' | 'plan' | 'task' | 'comment' | 'summary';

/** 리더가 한 참가자에게 맡긴 일. 동시에 일하는 동안 파일을 고칠 수 있는 건 `canEdit` 인 한 명뿐이다. */
export type RoomTask = {
  text: string;
  canEdit: boolean;
};

/** 참가자 답의 마지막 줄이 가리킨 다음 차례. 표시가 없으면 메시지에 null 로 남는다. */
export type RoomMessageHandoff =
  | { kind: 'done' }
  | { kind: 'pass' }
  | { kind: 'mention'; participantId: string }
  /** 마지막 줄에 이름만 여럿 적어 동시에 부른 참가자들. */
  | { kind: 'group'; participantIds: string[] };

/**
 * 룸이 지금 돌고 있는지. 메모리에만 있다 — 서버가 다시 뜨면 모두 `idle` 이다.
 * `pendingUserMessage` 는 참가자가 일하는 중에 사용자가 보낸 글이 다음 차례를
 * 기다리고 있다는 뜻이다.
 */
export type RoomRuntimeState = {
  status: 'idle' | 'running';
  /** 지금 일하는 참가자들 중 첫째. 한 명씩 일하던 때의 칸으로, 목록은 아래에 있다. */
  activeParticipantId: string | null;
  activeSessionId: string | null;
  /** 지금 일하는 참가자 전부. 일을 나눠 맡으면 여럿이 동시에 일한다. */
  activeParticipantIds: string[];
  activeSessionIds: string[];
  /** 지금 무엇을 하는 중인지. 화면이 "분담 작업 중", "의견 듣는 중"으로 보여준다. */
  phase: RoomPhase;
  turnCount: number;
  maxAutoTurns: number;
  pendingUserMessage: boolean;
  /** 기다리는 글 가운데 마지막 것의 번호. 화면이 이 글을 보여 주고 취소한다. */
  pendingMessageId: number | null;
  /** 차례와 따로 대화를 줄이고 있는 참가자. 일하는 참가자를 두고 쉬는 참가자만 먼저 줄일 때 생긴다. */
  compactingParticipantIds: string[];
  /**
   * 이 상태를 만든 순서. 늘기만 한다. REST 응답과 `room_state` 프레임이 뒤바뀌어
   * 도착해도 화면이 더 오래된 상태로 되돌아가지 않게 한다.
   */
  revision: number;
};

/** 룸이 지금 하는 일: 쉼, 한 참가자의 차례, 동시 분담 작업, 의견 듣기, 리더의 정리. */
export type RoomPhase = 'idle' | 'turn' | 'working' | 'discussing' | 'summarizing';

/** 룸 하나를 화면에 그리는 데 필요한 전부. REST 응답 그대로다. */
export type RoomDetail = {
  room: {
    roomId: string;
    hostSessionId: string;
    projectPath: string;
    permissionMode: RoomPermissionMode;
    maxAutoTurns: number;
    /** 리더가 일을 나눠 맡기고 맡은 참가자들이 동시에 일하는지. */
    splitWork: boolean;
    /** 답마다 나머지 참가자가 짧게 의견을 내는지. */
    discussion: boolean;
    /** 방장(호스트)이 부른 참가자만 답하는지. 부른 참가자의 답은 방장에게 돌아간다. */
    hostLed: boolean;
    /** 참가자 세션의 맥락이 많이 차면 그 차례 전에 스스로 줄이는지. */
    autoCompact: boolean;
    /** 자동 압축 턴 기준. 지난번에 줄인 뒤로 이만큼 차례가 돌면 줄인다. 0 이면 끔. */
    autoCompactEveryTurns: number;
    /** 자동 압축 토큰 기준. 맥락에 이만큼 차면 줄인다. 0 이면 맥락 창의 60%. */
    autoCompactTokens: number;
    /** 라운드가 완전히 끝났을 때(참가자 한 명이 아니라 전체) 텔레그램으로 알리는지. */
    notifyTelegram: boolean;
    createdAt: string;
  };
  participants: RoomParticipant[];
  /** 퇴장한 참가자. 타임라인의 지난 발언에 이름을 붙이는 데만 쓴다. */
  formerParticipants: RoomParticipant[];
  /** 최근 메시지만 싣는다. 그 앞이 더 있으면 `hasOlderMessages` 가 참이다. */
  messages: RoomMessage[];
  /** `messages` 앞에 아직 싣지 않은 메시지가 있는지. */
  hasOlderMessages: boolean;
  state: RoomRuntimeState;
};

//----------------- AGENT SDK UPDATES ------------

/**
 * 화면에 보여줄 에이전트 SDK 새 버전 하나. 기록은 `scripts/agent-sdk-update.mjs` 가
 * `.run/agent-sdk-update.json` 에 남기고, 서버는 읽기만 한다.
 *
 * - `available`: 설치할 수 있다
 * - `running`: 설치·검사 중이다. `step` 이 지금 단계다
 * - `failed`: 검사에 실패해 원래 버전으로 되돌렸다. `reason` 이 이유다
 * - `applied`: 설치를 마쳤지만 이 서버는 아직 예전 코드를 쓴다. 재시작하면 사라진다
 */
export type AgentSdkUpdate = {
  name: string;
  installed: string | null;
  latest: string;
  status: 'available' | 'running' | 'failed' | 'applied';
  step?: string;
  reason?: string;
};

// ---------------------------

//----------------- SERVER RESTART ------------

/**
 * 화면에서 이 서버를 재시작할 수 있는지와 진행 상태. `/health` 로 나간다. 성공하면 새
 * 서버가 `idle` 로 답하고, `failed` 는 빌드가 깨져 예전 서버가 남은 경우다.
 */
export type ServerRestartState = {
  available: boolean;
  status: 'idle' | 'running' | 'failed';
};

// ---------------------------

//----------------- APP UPDATE ------------

/** 새 버전에 들어간 커밋 하나. 업데이트 탭이 무엇이 바뀌는지 미리 보여 준다. */
export type AppUpdateChange = {
  hash: string;
  subject: string;
  date: string;
  /** 커밋 본문의 `- ` 줄들. 짧은 설명으로 쓴다. */
  details: string[];
};

/**
 * 설치된 버전과 저장소(`origin/main`)의 버전을 비교한 결과. `/api/system/update-status` 로 나간다.
 * git 으로 설치하지 않았으면 `supported` 가 false 다.
 */
export type AppUpdateStatus = {
  supported: boolean;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  /** 받아야 할 커밋 수. 버전 커밋도 센다. */
  behindCount: number;
  changes: AppUpdateChange[];
  checkedAt: string | null;
  error: string | null;
};

// ---------------------------

/**
 * 설정의 "외부 연결" 화면이 보는 상태. ai-cli 전체를 cloudflared 임시 터널로 바깥에 연다.
 * 세션 공유와 같은 터널을 쓴다.
 */
export type RemoteAccessState = {
  /** 켜 두기로 했는지. 켜 두면 서버를 다시 띄워도, 터널이 끊겨도 다시 연다. */
  enabled: boolean;
  /** 주소가 바뀌면 텔레그램 봇으로 알릴지. */
  notifyTelegram: boolean;
  /** 텔레그램 봇이 연결돼 있어 알림을 보낼 수 있는지. */
  telegramReady: boolean;
  tunnel: {
    state: 'off' | 'starting' | 'on' | 'error';
    url: string | null;
    error: string | null;
  };
  /** 끊겨서 다시 열 예정이면 그 시각(ms). */
  retryAt: number | null;
};

/** 내려받을 것. 폴더면 zip 으로 묶어 보낸다. */
export type FileTreeDownloadTarget = { path: string; name: string; isDirectory: boolean };
