import type { TFunction } from 'i18next';
import type { CSSProperties } from 'react';
import type { NavigateFunction } from 'react-router-dom';

//----------------- LLM PROVIDER MODEL CATALOG ------------

/** Identifies which coding-agent CLI backs a session, project selection or model list. */
export type LLMProvider = 'claude' | 'cursor' | 'codex' | 'opencode';

/** One selectable model in a provider's model menu, including its optional reasoning-effort choices. */
export type ProviderModelOption = {
  value: string;
  label: string;
  description?: string;
  recordId?: number;
  isCustom?: boolean;
  effort?: {
    default?: string;
    values: {
      value: string;
      description?: string;
    }[];
  };
};

/** The full model catalog for one provider: every option plus the value used when the user has not chosen one. */
export type ProviderModelsDefinition = {
  OPTIONS: ProviderModelOption[];
  DEFAULT: string;
};

/** User-supplied fields for creating or editing a custom provider model entry. */
export type CustomProviderModelInput = {
  model: string;
  id: string;
};

/** Mutation callbacks a model menu calls to persist custom provider models. */
export type ProviderModelActions = {
  create(provider: LLMProvider, input: CustomProviderModelInput): Promise<void>;
  update(
    provider: LLMProvider,
    existing: ProviderModelOption,
    input: CustomProviderModelInput,
  ): Promise<void>;
  remove(provider: LLMProvider, existing: ProviderModelOption): Promise<void>;
};

// ---------------------------

//----------------- PROJECTS AND SESSIONS ------------

/** Identifies the workspace pane the user is looking at; plugin panes are namespaced by plugin id. */
export type AppTab = 'chat' | 'files' | 'shell' | 'git' | 'tasks' | 'browser' | `plugin:${string}`;

/** A message queued to be sent to a session at a future time. */
export type ScheduledMessage = {
  id: string;
  sessionId: string;
  content: string;
  options: Record<string, unknown>;
  /** ISO instant, so the schedule does not move when the user changes time zone. */
  scheduledFor: string;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  /** Why it did not go, when `status` is `failed`. */
  failureReason: string | null;
  createdAt: string;
};

/** 예약·신호를 받을 수 있는 대화. 서버의 `listSignalTargets` 가 돌려준다. */
export type SignalTarget = {
  sessionId: string;
  shortId: string;
  title: string;
  /** 프로젝트 폴더 이름. */
  projectName: string;
  /** 사이드바에 보이는 프로젝트 이름. 화면에는 이것을 쓴다. */
  projectLabel: string;
  projectPath: string;
  provider: string;
  /** 룸이 된 대화. 보낸 글은 룸 메시지로 올라가 방장이 받는다. */
  isRoom: boolean;
  updatedAt?: string;
};

/** The local model answering in a session or for a room participant; `model` is the server's own id and decides the logo. */
export type SessionLocalModel = { accountId: string; name: string; model: string };

/** A single conversation inside a project, as returned by the sessions API and rendered in the sidebar and chat. */
export type ProjectSession = {
  id: string;
  title?: string;
  summary?: string;
  name?: string;
  createdAt?: string;
  created_at?: string;
  updated_at?: string;
  lastActivity?: string;
  messageCount?: number;
  provider?: LLMProvider;
  __provider?: LLMProvider;
  /** Set when a local model answers; `provider` is still `claude`, so show `localModel.name` and pick the logo with `getAgentMark`. */
  localModel?: SessionLocalModel;
  // Tags the session with the owning project's DB `projectId` so UI handlers
  // (session switching, sidebar focus, etc.) can match against selectedProject.
  __projectId?: string;
  /** 이 브라우저에서 잠겨 있으면 풀어야 할 잠금. 이때 서버는 이름만 준다. */
  lockKey?: string;
  /** 사이드바에 고정한 대화인지(서버 요약 기준). 화면의 고정 상태는 고정 목록이 기준이다. */
  isPinned?: boolean;
  /** 갈라 낸 원래 대화의 앱 id. 포크가 아니면 없거나 null. */
  forkedFromSessionId?: string | null;
  /**
   * 프로젝트 트리가 페이지 밖 부모까지 이어 그리도록 서버가 함께 주는 조상 대화.
   * 같은 프로젝트·provider 의 보관 안 된 조상만 들어 있고, 페이지 개수에는 세지 않는다.
   */
  forkAncestors?: ProjectSession[];
  [key: string]: unknown;
};

/** Pagination metadata returned alongside a project's session page. */
type ProjectSessionMeta = {
  total?: number;
  hasMore?: boolean;
  [key: string]: unknown;
};

/** Task Master provisioning state for a project, used to decide whether the tasks tab is available. */
type ProjectTaskmasterInfo = {
  hasTaskmaster?: boolean;
  status?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

// After the projectName → projectId migration the backend no longer returns a
// folder-derived `name` string. Projects are now addressed everywhere by the
// DB-assigned `projectId` (primary key in the `projects` table), and the UI
// uses the same identifier for routing, state keys and API calls.
/** A workspace project as the UI knows it: identity, path, star state and its loaded sessions. */
export type Project = {
  projectId: string;
  displayName: string;
  fullPath: string;
  path?: string;
  isStarred?: boolean;
  sessions?: ProjectSession[];
  /**
   * provider 별 마지막 대화 시각(ISO). 서버가 세션 전체를 집계해 내려준다.
   *
   * 사이드바 프로젝트 행은 접힌 상태에서도 마지막 대화 시각을 보여주는데,
   * `sessions` 에는 첫 페이지만 들어 있어 화면에서는 그 값을 계산할 수 없다.
   * provider 로 나뉘어 있는 것은 설정에서 꺼 둔 CLI 의 세션 시각을 빼고 볼 수
   * 있게 하기 위해서다.
   */
  lastActivityByProvider?: Record<string, string>;
  sessionMeta?: ProjectSessionMeta;
  taskmaster?: ProjectTaskmasterInfo;
  /** 이 브라우저에서 잠겨 있으면 풀어야 할 잠금. 이때 서버는 이름만 주고 대화는 보내지 않는다. */
  lockKey?: string;
  [key: string]: unknown;
};

/** 프로젝트(`project:<id>`), 대화(`session:<id>`), 사이드바 그룹(`group:<id>`) 잠금 현황. 풀었는지는 브라우저마다 다르다. */
export type ProjectLocksState = {
  locks: Array<{ key: string; isUnlocked: boolean }>;
};

/** 잠금 창이 다룰 대상. `name` 은 창 제목에 보이는 프로젝트·대화·그룹 이름이다. */
export type ProjectLockTarget = { key: string; name: string };

/** Progress payload streamed while the backend enumerates projects, used to drive the sidebar loading bar. */
export type LoadingProgress = {
  kind?: 'loading_progress';
  phase?: string;
  current: number;
  total: number;
  currentProject?: string;
  [key: string]: unknown;
};

// ---------------------------

//----------------- RELEASES ------------

/** The latest GitHub release for the app, rendered by the update prompt. */
export type ReleaseInfo = {
  title: string;
  body: string;
  htmlUrl: string;
  publishedAt: string;
};

/**
 * 에이전트 SDK 새 버전 하나(`/health` 의 `agentSdkUpdates`). 사이드바 상자가 상태에 따라
 * 설치·건너뛰기 단추, 진행 단계, 실패 이유, 재시작 안내를 보여준다.
 */
export type AgentSdkUpdate = {
  name: string;
  installed: string | null;
  latest: string;
  status: 'available' | 'running' | 'failed' | 'applied';
  /** `running` 일 때 지금 단계. */
  step?: string;
  /** `failed` 일 때 이유. */
  reason?: string;
};

/** 화면에서 서버를 재시작할 수 있는지와 진행 상태(`/health` 의 `serverRestart`). */
export type ServerRestartState = {
  available: boolean;
  status: 'idle' | 'running' | 'failed';
};

/** How this CloudCLI install was obtained; decides whether the UI offers a self-update action. */
export type InstallMode = 'git' | 'npm';

// ---------------------------

//----------------- SESSION PROCESSING STATE ------------

/** What a session that is currently producing a response is doing, as shown by the activity indicator. */
export type SessionActivity = {
  /** Provider-supplied status line; null renders the default activity label. */
  statusText: string | null;
  canInterrupt: boolean;
  /**
   * When this request was first marked as processing (client clock). Drives
   * the elapsed-time display and the stale `chat_subscribed` idle-ack guard.
   */
  startedAt: number;
};

/** Every session currently producing a response, keyed by session id. Read it to tell whether a session is busy. */
export type SessionActivityMap = ReadonlyMap<string, SessionActivity>;

/** Marks a session as producing a response; call it as soon as a send is dispatched so the UI reacts immediately. */
export type MarkSessionProcessing = (
  sessionId?: string | null,
  activity?: { statusText?: string | null; canInterrupt?: boolean },
) => void;

/** Marks a session as finished; `ifStartedBefore` lets a late acknowledgement clear only a stale run. */
export type MarkSessionIdle = (
  sessionId?: string | null,
  opts?: { ifStartedBefore?: number },
) => void;

/** Replaces the whole processing map with the server's view, used by the periodic running-sessions poll. */
export type SyncProcessingSessions = (
  sessions: readonly SessionActivitySnapshot[],
) => void;

/** Reports whether one session is currently producing a response. */
export type IsSessionProcessing = (sessionId?: string | null) => boolean;

/** One running session as reported by the server, before it is folded into the client-side activity map. */
export type SessionActivitySnapshot = {
  sessionId: string;
  statusText?: string | null;
  canInterrupt?: boolean;
  startedAt?: number;
};

// ---------------------------

//----------------- REALTIME TRANSPORT ------------

/**
 * One frame received from the chat websocket. The server guarantees every
 * frame carries a `kind` (provider message kinds plus gateway kinds such as
 * `chat_subscribed`, `session_upserted`, `loading_progress`,
 * `protocol_error`). The synthetic `websocket_reconnected` kind is injected
 * client-side when the socket re-opens after a drop.
 */
export type ServerEvent = {
  kind?: string;
  type?: string;
  sessionId?: string;
  seq?: number;
  [key: string]: unknown;
};


// ---------------------------

//----------------- SHARED UI PRIMITIVES ------------

/** Progress state of a single queue row, driving the indicator the Queue primitive renders. */
export type QueueItemStatus = 'completed' | 'in_progress' | 'pending';

// ---------------------------

//----------------- AUTH ------------


// ---------------------------

//----------------- CHAT MESSAGES AND PERMISSIONS ------------

/** Permission preset a provider runs a turn under ('default', 'acceptEdits', 'auto', 'bypassPermissions' or 'plan'), chosen in the composer and sent with each message; the backend capability matrix decides which values a given provider accepts. */
export type PermissionMode = 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'plan';

/** A non-image file attached to a chat message, described by its path in the server-managed attachment store plus display metadata so it can be listed and downloaded. */
export type ChatAttachment = {
  /** Absolute path inside the server-managed chat attachment store. */
  path?: string;
  name?: string;
  mimeType?: string;
  size?: number;
};

/** A chat attachment that is an image, extending ChatAttachment with the inline base64 data URL that Claude history uses when no stored path is available. */
export type ChatImage = {
  /** Inline data URL (Claude history stores image attachments as base64). */
  data?: string;
} & ChatAttachment;

/** One stored memory an assistant reply drew on, naming the file and line range read plus what was taken from it, shown as a footnote under the reply so a memory-derived claim stays traceable. */
export type MemoryCitation = {
  /** File and line range that was read, e.g. `MEMORY.md:137-142`. */
  source: string;
  /** What the reply took from that range, when the provider states it. */
  note?: string;
};

/** One entry in a subagent's recorded timeline, normalized by the backend from either provider's transcript; `kind` decides whether the tool fields or `content` carry the entry, so read only the set that matches. */
export type SubagentActivity = {
  kind: 'tool' | 'text' | 'thinking';
  timestamp?: string;
  toolId?: string;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: ToolResult | null;
  content?: string;
};

/** Identity and lifecycle of one spawned subagent as the backend reports it; present on the tool call that spawned the agent and used to draw its container header. */
export type SubagentInfo = {
  id: string;
  name?: string;
  type?: string;
  description?: string;
  status: 'running' | 'completed' | 'failed';
  model?: string;
  /** Total entries the agent recorded, which exceeds the received timeline when a long run was truncated for transport. */
  activityCount?: number;
};

/** One rendered entry in a chat transcript — user turn, assistant turn, tool call and result, local command output, or subagent container — and the shape the chat message list and message components consume. */
export type ChatMessage = {
  type: string;
  content?: string;
  displayText?: string;
  timestamp: string | number | Date;
  images?: ChatImage[];
  files?: ChatAttachment[];
  reasoning?: string;
  /**
   * The provider's identifier for the transcript row behind this message, when
   * the provider has stable per-row identity. Present on user turns from
   * Claude; it is the anchor "edit this message" and "fork from here" send back.
   */
  transcriptAnchorId?: string;
  /**
   * 이 메시지가 앱 바깥에서 들어왔을 때의 통로. 브라우저에서 친 메시지에는
   * 없다. 기록에 작은 배지로 표시된다.
   */
  source?: 'telegram' | 'share';
  /**
   * Set on the optimistic echo of a message being sent as a replacement for an
   * already-sent one, naming the anchor it replaces. Local to this client.
   */
  replacesAnchorId?: string;
  isThinking?: boolean;
  isStreaming?: boolean;
  isToolUse?: boolean;
  toolName?: string;
  toolInput?: unknown;
  toolResult?: ToolResult | null;
  toolId?: string;
  toolCallId?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  isSubagentContainer?: boolean;
  /** The agent this row spawned, when it spawned one. Its presence is what makes a row a subagent container. */
  subagent?: SubagentInfo;
  /** What that agent did, in order. Empty while the agent is still starting up. */
  subagentActivity?: SubagentActivity[];
  /** Stored memory this reply drew on, shown as a footnote beneath it. */
  memoryCitations?: MemoryCitation[];
  /** Lifecycle the provider reported for this tool call, when it reports one; otherwise the status is inferred from whether a result has arrived. */
  toolStatus?: string;
  [key: string]: unknown;
};

/** The user's locally persisted Claude preferences (allowed and disallowed tool lists, permission skipping and project sort order) read from and written back to browser storage. */
export type ClaudeSettings = {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
  projectSortOrder: string;
  lastUpdated?: string;
  [key: string]: unknown;
};

/** A proposed Claude tool-permission rule derived from a denied tool call, offered to the user so that tool can be added to the stored allow list in one click. */
export type ClaudePermissionSuggestion = {
  toolName: string;
  entry: string;
  isAllowed: boolean;
};

/** Outcome of writing a tool-permission rule into the stored Claude settings, reporting whether it succeeded, whether the rule was already allowed, and the resulting settings. */
export type PermissionGrantResult = {
  success: boolean;
  alreadyAllowed?: boolean;
  updatedSettings?: ClaudeSettings;
};

/** A tool-permission request awaiting the user's decision, identified by its requestId and carrying the tool name, input and context needed to render the prompt and reply to the backend. */
export type PendingPermissionRequest = {
  requestId: string;
  toolName: string;
  input?: unknown;
  context?: unknown;
  sessionId?: string | null;
  receivedAt?: Date;
  /** When the server closes the request on its own (ISO). Absent from servers that predate the limit. */
  expiresAt?: string;
};

/** A request waiting for the user in any running session, as the running-session list reports it. Holds only what the sidebar marks and alerts need; the request itself arrives when the session is subscribed. */
export type PendingApprovalSummary = {
  requestId: string;
  toolName: string;
};

/** Requests waiting for the user, keyed by session id. Sessions with none are absent. */
export type PendingApprovalsBySession = ReadonlyMap<string, readonly PendingApprovalSummary[]>;

/** One question asked by the AskUserQuestion tool, with its answer options and whether more than one option may be selected. */
export type Question = {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
};

/** Options for a programmatic session navigation, currently only whether the route change should replace the current history entry instead of pushing a new one. */
export type SessionNavigationOptions = {
  replace?: boolean;
  /** Open a room host session as its own plain chat instead of the room view. */
  view?: 'chat';
};

/** Context handed to the workspace when a chat run creates a session, naming the provider that created it, the owning project and the session summary, so the session can be selected and labelled. */
export type SessionEstablishedContext = {
  provider: LLMProvider;
  project: Project;
  summary?: string | null;
};

/** The result returned for a tool call, carrying its content, error flag, timestamp and any provider-specific extras that the tool renderers read. */
export type ToolResult = {
  content?: unknown;
  isError?: boolean;
  timestamp?: string | number | Date;
  toolUseResult?: unknown;
  [key: string]: unknown;
};

/** One selectable answer for a Question, with the label shown to the user and an optional explanatory description. */
type QuestionOption = {
  label: string;
  description?: string;
};

// ---------------------------

//----------------- CHAT SESSION STORE ------------

/** A provider-agnostic transcript event as normalized by the backend adapters, with all kind-specific fields kept flat; it is the shape the session store holds and that chat converts into ChatMessage for rendering, so treat it as the wire contract rather than a view model. */
export type NormalizedMessage = {
  id: string;
  /**
   * The provider's own id for the transcript row behind this message, when the
   * provider has stable per-row identity (today: Claude). Sent back as the
   * anchor for "edit this message" and "fork from here".
   */
  transcriptAnchorId?: string;
  /**
   * Set only on the client-side optimistic echo of an edited message, naming
   * the anchor that echo replaces. Never sent by the backend.
   *
   * The truncation that follows an edit clears every live row, because they
   * belonged to the turn being replaced. This tag is what tells the store the
   * replacement itself is not one of them.
   */
  replacesAnchorId?: string;
  /**
   * How many persisted rows survived the cut this echo was sent for, stamped
   * when the truncation is applied.
   *
   * The echo is retired once the provider persists it, and that is decided by
   * matching text and attachments inside a time window. That is enough until a
   * rewind re-stamps the surviving turns — a provider that has to branch
   * writes the copy with the timestamps of the copy — because an earlier turn
   * with the same words then sits inside the window and retires the message
   * the user just sent. The replacement can only be a row that was not there
   * when the cut was made, so this is where those rows begin.
   */
  replacesAfterRowCount?: number;
  sessionId: string;
  timestamp: string;
  provider: LLMProvider;
  kind: MessageKind;
  /**
   * Per-run monotonic sequence number assigned by the backend to live
   * websocket events. Used to compute `lastSeq` for `chat.subscribe` replay;
   * REST history messages do not carry it.
   */
  seq?: number;

  // kind-specific fields (flat for simplicity)
  role?: 'user' | 'assistant';
  content?: string;
  /**
   * 이 메시지가 앱 바깥에서 들어왔을 때의 통로. 브라우저에서 친 메시지에는
   * 없다. 기록을 나중에 볼 때 밖에서 급히 시킨 것인지 구분하려고 붙인다.
   */
  source?: 'telegram' | 'share';
  /**
   * Mirrors optional transcript metadata from the server.
   *
   * These fields are currently used by Claude history normalization so local
   * slash commands, local stdout, and compact summaries do not disappear when
   * the session store hydrates from REST history.
   */
  displayText?: string;
  commandName?: string;
  commandMessage?: string;
  commandArgs?: string;
  isLocalCommand?: boolean;
  isLocalCommandStdout?: boolean;
  isCompactSummary?: boolean;
  images?: Array<{ path?: string; data?: string; name?: string }>;
  files?: Array<{ path?: string; name?: string; mimeType?: string; size?: number }>;
  toolName?: string;
  toolInput?: unknown;
  toolId?: string;
  toolResult?: { content: string; isError: boolean; toolUseResult?: unknown } | null;
  isError?: boolean;
  text?: string;
  tokens?: number;
  canInterrupt?: boolean;
  tokenBudget?: unknown;
  requestId?: string;
  input?: unknown;
  context?: unknown;
  newSessionId?: string;
  status?: string;
  summary?: string;
  exitCode?: number;
  actualSessionId?: string;
  parentToolUseId?: string;
  /** Timeline of a spawned subagent's work, attached by the backend to the tool call that spawned it. */
  subagentTools?: SubagentActivity[];
  /** Identity and lifecycle of that subagent. */
  subagent?: SubagentInfo;
  /** Stored memory this reply drew on, when the provider reports it. */
  memoryCitations?: MemoryCitation[];
  isFinal?: boolean;
  // Cursor-specific ordering
  sequence?: number;
  rowid?: number;
};

/** Discriminator on NormalizedMessage naming which kind of transcript event it carries — plain text, tool use or result, thinking, stream delta or end, error, completion, status, permission request/resolution/cancellation, session creation, interactive prompt, or task notification. */
type MessageKind =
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

// ---------------------------

//----------------- CHAT COMPOSER ------------

/** Result payload of the chat `/model` slash command, describing the session's current provider and model plus the model catalog it may switch to, used to populate the command modal's model picker. */
export type ModelCommandData = {
  current?: {
    provider?: string;
    providerLabel?: string;
    model?: string;
  };
  available?: Partial<Record<LLMProvider, string[]>>;
  availableModels?: string[];
  availableOptions?: ProviderModelOption[];
  defaultModel?: string;
};

/** Result payload of the chat `/cost` slash command, carrying the session's token usage totals and input/output breakdown for the command modal's usage view. */
export type CostCommandData = {
  tokenUsage?: {
    used?: number;
    total?: number;
    /** 컨텍스트 윈도우에 남은 여유분. 서버가 `total - used`로 계산해 보낸다. */
    remaining?: number;
  };
  tokenBreakdown?: {
    input?: number;
    output?: number;
  };
  provider?: string;
  model?: string;
};

/** Result payload of the chat `/status` slash command, carrying server version, uptime, provider/model and process telemetry for the command modal's status view. */
export type StatusCommandData = {
  version?: string;
  packageName?: string;
  uptime?: string;
  model?: string;
  provider?: string;
  nodeVersion?: string;
  platform?: string;
  pid?: number;
  memoryUsage?: {
    rssMb?: number;
    heapUsedMb?: number;
    heapTotalMb?: number;
  };
};

/** Result payload of the chat `/help` slash command, carrying either pre-rendered help content or the list of available commands for the command modal's help view. */
export type HelpCommandData = {
  content?: string;
  format?: string;
  commands?: Array<{
    name: string;
    description?: string;
    namespace?: string;
  }>;
};

/** Wrapper pairing a CommandModalKind with its matching command result data; pass it as the single payload prop that tells the chat command modal which slash-command result to render, or null to close it. */
export type CommandModalPayload = {
  kind: CommandModalKind;
  data: HelpCommandData | ModelCommandData | CostCommandData | StatusCommandData;
};

/** A composer message queued while its session is still busy, holding the text, the in-memory and already-uploaded attachments and the send options snapshotted at queue time so it can be auto-sent unchanged once the session goes idle. */
export type QueuedDraft = {
  content: string;
  /** Browser files retained while this composer stays mounted, for editing. */
  attachments: File[];
  /** JSON-safe descriptors uploaded when the message is queued. */
  uploadedAttachments?: unknown[];
  /**
   * Send options snapshotted at queue time. Persisted with the draft so the
   * app-level auto-send can dispatch the message with the right model and
   * permission settings while another session is being viewed.
   */
  options?: QueuedSendOptions;
};

/**
 * 실행 중인 턴에 끼워 넣었지만(steering) 에이전트가 아직 읽지 않은 대기 글. 컴포저가
 * 메아리가 대화에 닿을 때까지 카드로 보여 준다. 서버가 턴에 넣었다고 확인하기 전에는
 * `sending`, 그 뒤에는 `accepted`. 보낸 탭에만 있다. 받아 주지 않거나 읽지 않은 채 턴이
 * 끝나면 `draft` 를 대기열 맨 앞으로 되돌린다.
 */
export type PendingSteer = {
  /** 보낼 때 쓴 UUID. 기록 줄과 실시간 메아리도 이 id 를 단다. */
  messageId: string;
  /** 글을 넣은 턴의 세션. */
  sessionKey: string;
  /** 대기열에서 꺼낸 원래 글. 되돌릴 때 그대로 다시 넣는다. */
  draft: QueuedDraft;
  status: 'sending' | 'accepted';
};

/**
 * 실시간 처리기가 컴포저에 알리는 끼워 넣은 글의 결과. `accepted`(서버가 턴에 넣음),
 * `refused`(받을 턴이 없음 — 대기열로 되돌린다), `delivered`(에이전트가 읽어 메아리가
 * 대화에 닿음). `delivered` 는 실시간 사용자 글마다 알리므로 컴포저가 제 id 와 맞춰 본다.
 */
export type SteerOutcome = 'accepted' | 'refused' | 'delivered';

/** Viewport-relative placement box (right/bottom offsets plus max height and width) computed for a composer popover so the model and permission menus stay inside the window. */
export type ComposerMenuAnchor = {
  right: number;
  /** Set when the menu grows upward from its trigger; mutually exclusive with `top`. */
  bottom?: number;
  /** Set when the menu grows downward instead, because there is no room above. */
  top?: number;
  maxHeight: number;
  maxWidth: number;
};

/** One selectable slash command — built-in, user-defined or skill-backed — as listed in the chat composer's command menu and executed when the user picks it. */
export type SlashCommand = {
  name: string;
  description?: string;
  namespace?: string;
  path?: string;
  type?: 'built-in' | 'custom' | 'skill' | string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

/** What the chat composer's command menu lists: everything while typing `/`, or one kind when opened from its button. */
export type CommandMenuKind = 'all' | 'skills' | 'commands';

/** Discriminator naming which slash-command result the chat command modal is showing: 'help', 'models', 'cost' or 'status'. */
type CommandModalKind = 'help' | 'models' | 'cost' | 'status';

/**
 * One already-sent user turn offered as a cut point in the token-usage modal.
 *
 * `anchorId` is the transcript anchor the provider resumes through, so only
 * turns the provider can actually address belong in this list.
 */
export type ConversationCutPoint = {
  anchorId: string;
  preview: string;
  timestamp?: number | string | Date;
};

// ---------------------------

//----------------- CHAT VOICE ------------

/** Lifecycle state of the composer's push-to-talk microphone: 'idle', 'recording' or 'transcribing'. */
export type VoiceInputState = 'idle' | 'recording' | 'transcribing';

/** Immutable snapshot of the app-level text-to-speech player for one utterance — its play state plus any error message — read by components so read-aloud state survives re-renders and chat switches. */
export type VoiceSnapshot = { state: VoicePlayState; error: string | null };

/** Playback state of a text-to-speech utterance: 'idle', 'loading' or 'playing'. */
export type VoicePlayState = 'idle' | 'loading' | 'playing';

// ---------------------------

//----------------- CHAT STORAGE ------------

/**
 * Composer options captured when a message is queued, so the message can be
 * sent later with the exact settings (model, permission mode, tools) the
 * session's composer had at queue time — even from outside the composer,
 * e.g. the app-level auto-send that fires while another session is viewed.
 */
export type QueuedSendOptions = Record<string, unknown>;

// ---------------------------

//----------------- CHAT MESSAGE RENDERING ------------

/** Function that turns an old/new string pair into rendered diff lines; the chat session state supplies one memoized, caching instance so each file diff is computed only once. */
export type DiffCalculator = (oldStr: string, newStr: string) => DiffLine[];

/** How many calls of one kind a collapsed tool group holds. `kind` picks the translated label; `name` is the MCP server or tool shown instead when the kind is 'other'. */
export type ToolGroupCount = {
  kind: string;
  name?: string;
  count: number;
};

/** A synthetic transcript entry standing for a run of consecutive tool calls and the visible reasoning between them, produced by the message grouping pass and identified by its `_isGroup` flag so the message list can collapse the run into one expandable block. */
export type ToolGroupItem = {
  _isGroup: true;
  /** The first call's tool. A run may mix tools; `counts` says which. */
  toolName: string;
  messages: ChatMessage[];
  timestamp: ChatMessage['timestamp'];
  /**
   * Summary line for the collapsed group, built while grouping so the tool-input
   * JSON parsing it needs never runs during render.
   */
  preview: string;
  /** What the run is doing now: the calls still running, or the latest one between calls. Shown instead of `preview` while the run is live. */
  activity: string;
  /** Calls per kind, in first-use order, then the reasoning blocks as kind 'thinking'. */
  counts: ToolGroupCount[];
};

/** One line of a rendered file diff, marked 'added' or 'removed', with its text and line number. */
export type DiffLine = {
  type: 'added' | 'removed';
  content: string;
  lineNum: number;
};

/** How many lines one file edit added and removed, for the `+12 -3` badge on a diff's header. */
export type DiffStats = {
  added: number;
  removed: number;
};

// ---------------------------

//----------------- CHAT TOOL RENDERING ------------

/** One entry of an agent todo list as produced by the TodoWrite/TodoRead tools, rendered as a single status row in the tool todo-list view. */
export type TodoItem = {
  id?: string;
  content: string;
  status: string;
  priority?: string;
  activeForm?: string;
};

/** Display state of a tool call — 'running', 'completed', 'error' or 'denied' — used to choose the status badge and styling shown beside it in the transcript. */
export type ToolStatus = 'running' | 'completed' | 'error' | 'denied';

/** Props contract that every interactive permission panel implements, giving the panel the pending request and the callback it calls to allow or deny that request; use it when registering a panel in the permission panel registry. */
export type PermissionPanelProps = {
  request: PendingPermissionRequest;
  onDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; updatedInput?: unknown },
  ) => void;
};

// ---------------------------

//----------------- CODE EDITOR ------------

/** The before/after strings of a pending edit attached to a file opened in the code editor, used to drive the editor's inline merge/diff view; extra keys are tolerated because it comes straight from tool payloads. */
export type CodeEditorDiffInfo = {
  old_string?: string;
  new_string?: string;
  [key: string]: unknown;
};

/** A file handed to the code editor for viewing or editing, carrying its display name, workspace-relative path, owning DB projectId for read/save requests and any diff to highlight. */
export type CodeEditorFile = {
  name: string;
  path: string;
  // DB projectId; used by the editor to build `/api/file-tree/projects/:projectId/file`
  // URLs for reading and saving content.
  projectId?: string;
  diffInfo?: CodeEditorDiffInfo | null;
  // 채팅의 "보기" 단추로 연 파일. 문서는 미리보기로 시작하고, 디스크에서 바뀌면 다시 읽는다.
  document?: boolean;
  [key: string]: unknown;
};

/** The category of browser-renderable media a file maps to, used by the code editor to decide whether to show an inline image, PDF, video or audio preview instead of a text buffer. */
export type PreviewKind = 'image' | 'pdf' | 'video' | 'audio';

// ---------------------------

//----------------- FILE TREE ------------

/** Progress, completion or failure state of one in-flight file-tree upload, produced by the upload hook and rendered by the file tree's progress banner. */
export type FileTreeUploadProgressState = {
  status: 'uploading' | 'complete' | 'error';
  progress: number;
  fileCount: number;
  uploadedCount?: number;
  fileName?: string;
  targetPath?: string;
  error?: string;
};

/** Which density the file tree renders its rows at (simple, compact or detailed), chosen in the file tree header and persisted in local storage. */
export type FileTreeViewMode = 'simple' | 'compact' | 'detailed';

/** One file or directory entry in a project's file listing, with directories carrying their loaded `children`; used across the file tree for rendering, searching and filtering. */
export type FileTreeNode = {
  name: string;
  type: FileTreeItemType;
  path: string;
  size?: number;
  modified?: string;
  permissionsRwx?: string;
  children?: FileTreeNode[];
  [key: string]: unknown;
};

/** The image the file tree asked to preview, carrying the path plus the DB `projectId` the image viewer needs to build its raw content URL. */
export type FileTreeImageSelection = {
  name: string;
  path: string;
  projectPath?: string;
  // DB projectId; used by ImageViewer to build the raw content URL.
  projectId: string;
};


/** Whether a file tree entry is a file or a directory; use it instead of repeating the string union wherever `FileTreeNode`-shaped data is handled. */
type FileTreeItemType = 'file' | 'directory';

// ---------------------------

//----------------- GIT PANEL ------------

/** The old/new text of a single edit, handed to the code editor so it can open a file focused on that change. */
type FileDiffInfo = {
  old_string: string;
  new_string: string;
};

/** Callback the git panel calls to open a file in the code editor, optionally focused on one edit. */
export type FileOpenHandler = (filePath: string, diffInfo?: FileDiffInfo) => void;


/** Which tab the git panel is showing (changes, history, branches or worktrees), driving both the tab bar and which data its controller loads. */
export type GitPanelView = 'changes' | 'history' | 'branches' | 'worktrees';

/** Single-letter git status of a changed file (M, A, D or U), used to pick its label, badge styling and change group. */
export type FileStatusCode = 'M' | 'A' | 'D' | 'U';

/** The git action a confirmation dialog is guarding, selecting that dialog's title, action label and colour scheme. */
export type ConfirmActionType = 'discard' | 'delete' | 'commit' | 'pull' | 'push' | 'publish' | 'revertLocalCommit' | 'deleteBranch';

/** Payload of the git status endpoint: the current branch plus working-tree paths grouped by status, or the error and `notGitRepository` fields when the project has no usable repository. */
export type GitStatusResponse = {
  branch?: string;
  hasCommits?: boolean;
  modified?: string[];
  added?: string[];
  deleted?: string[];
  untracked?: string[];
  /** Paths with index-side changes — mirrors the real git index. */
  staged?: string[];
  error?: string;
  details?: string;
  /** True when the project directory is not a git repository — the UI offers `git init`. */
  notGitRepository?: boolean;
};

/** Upstream state of the current branch (remote name, ahead/behind counts, up-to-date flag) that the git panel header and branches view use to enable fetch, pull, push and publish. */
export type GitRemoteStatus = {
  hasRemote?: boolean;
  hasUpstream?: boolean;
  branch?: string;
  remoteBranch?: string;
  remoteName?: string | null;
  ahead?: number;
  behind?: number;
  isUpToDate?: boolean;
  message?: string;
  error?: string;
};

/** One commit in the history list, including the parent hashes and ref decorations the commit graph needs to lay out lanes. */
export type GitCommitSummary = {
  hash: string;
  author: string;
  email?: string;
  date: string;
  message: string;
  stats?: string;
  /** Parent commit hashes — drives the History view commit graph. */
  parents?: string[];
  /** Ref decorations, e.g. "HEAD -> main", "origin/main", "tag: v1.0". */
  refs?: string[];
};

/** Unified diff text keyed by file path, used both for working-tree diffs and for the per-file diffs of an expanded commit. */
export type GitDiffMap = Record<string, string>;

/** A pending confirmation dialog — its message, confirm handler and optional escalated alternative — raised by git panel actions and rendered by the shared Confirmation UI. */
export type ConfirmationRequest = {
  type: ConfirmActionType;
  message: string;
  onConfirm: () => Promise<void> | void;
  alternateConfirmation?: {
    label: string;
    description: string;
    actionLabel: string;
    onConfirm: () => Promise<void> | void;
  };
};

/** The `error` and `details` fields any git API response may carry; intersect it with a route's own payload type instead of redeclaring them. */
export type GitApiErrorResponse = {
  error?: string;
  details?: string;
};

/** Response of a git write endpoint such as commit, pull, push or revert: the shared error fields plus `success` and the raw git `output`. */
export type GitOperationResponse = GitApiErrorResponse & {
  success?: boolean;
  output?: string;
};

/** One git worktree as reported by the worktrees API, including its branch, ahead/behind counts and the linked project used to open it. */
export type WorktreeInfo = {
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

/** Choices made in the merge-worktree dialog (squash, commit message and whether to remove the worktree afterwards), passed straight to the merge request. */
export type MergeWorktreeOptions = {
  squash: boolean;
  message: string;
  removeAfterMerge: boolean;
};

/** Choices made in the remove-worktree dialog (force removal and whether to delete the worktree's branch), passed straight to the remove request. */
export type RemoveWorktreeOptions = {
  force: boolean;
  deleteBranch: boolean;
};

/** Pre-computed lane geometry for one row of the history commit graph, telling the graph strip which rails to draw above, through and below that commit's dot. */
export type CommitGraphRow = {
  /** Lane the commit dot sits in. */
  nodeLane: number;
  /** Total lanes visible in this row — determines the strip width. */
  laneCount: number;
  /** A line arrives at the node from the row above (some child expects this commit). */
  hasTopContinuation: boolean;
  /** The node's own lane continues below toward its first parent. */
  hasParentContinuation: boolean;
  /** Extra top lanes that merge into the node (multiple children / branch tips joining). */
  inbound: number[];
  /** Bottom lanes branching out of the node toward its extra parents (merge commits). */
  outbound: number[];
  /** Lanes whose lines pass straight through this row untouched. */
  passThrough: number[];
  /** Every lane still active below this row — rails continue through expanded content. */
  bottomLanes: number[];
};

// ---------------------------

//----------------- MCP SERVERS ------------

/** The LLM provider whose MCP server configuration is being read or written; use it to key provider-specific MCP capabilities such as supported scopes and transports. */
export type McpProvider = LLMProvider;

/** Where an MCP server definition is stored - the user's global provider config, Claude's project-local config, or a project workspace config - and therefore which config file a read or write targets. */
export type McpScope = 'user' | 'local' | 'project';

/** How a client connects to an MCP server (a stdio subprocess, streamable HTTP, or SSE); use it to decide which connection fields of a server or form apply. */
export type McpTransport = 'stdio' | 'http' | 'sse';

/** A plain string-to-string map used for the MCP environment variables and HTTP headers that are edited as `KEY=value` lines and sent as objects. */
export type KeyValueMap = Record<string, string>;

// Internal MCP shape; `projectId` replaces the legacy `name` field from the
// projectName → projectId migration.
export type McpProject = {
  projectId: string;
  displayName?: string;
  fullPath?: string;
  path?: string;
};

/** One MCP server as it is currently configured for a provider, as returned by the MCP API and rendered in the settings server list. */
export type ProviderMcpServer = {
  provider: McpProvider;
  name: string;
  scope: McpScope;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: KeyValueMap;
  cwd?: string;
  url?: string;
  headers?: KeyValueMap;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: KeyValueMap;
  workspacePath?: string;
  projectName?: string;
  projectDisplayName?: string;
};

/**
 * 관리 규격(`docs/local/mcp-manage-api.md`)을 지원하는 MCP 서버의 상태. `id` 는 MCP 주소의
 * origin 이고, `latest` 는 새 버전이 있을 때만 값이 있다.
 */
export type ManagedMcpServer = {
  id: string;
  name: string;
  /** 서버가 알려 준 한 줄 설명. 사용자가 적은 것이 있으면 그쪽을 보인다. */
  description?: string;
  version: string | null;
  latest: string | null;
  adminUrl: string | null;
  /** 카드의 페이지 단추. 이름 없는 첫 칸이 관리 화면이고, 주소는 ai-cli 를 거치는 `/mcp-page/…` 경로다. */
  pages: { label: string | null; url: string }[];
  actions: ('update' | 'restart')[];
  state: 'idle' | 'updating' | 'restarting' | 'failed' | 'offline';
  step?: string;
  error?: string;
  /** 지금 업데이트할 수 없는 이유. 이때 `actions` 에 update 가 없다. */
  updateUnavailable?: string;
  restartRequired: boolean;
  /** 업데이트·재시작 중에 서버가 스스로 푼 일(변경 보관, 백업 브랜치 등). 화면에 그대로 보인다. */
  notice?: string;
};

/** The complete editable state of the MCP server form, covering the structured connection fields and the raw JSON import text; convert it with createMcpPayloadFromForm before sending it to the API. */
export type McpFormState = {
  name: string;
  /** 화면에만 보이는 설명. CLI 설정에는 적지 않는다. */
  description: string;
  scope: McpScope;
  workspacePath: string;
  transport: McpTransport;
  command: string;
  args: string[];
  env: KeyValueMap;
  cwd: string;
  url: string;
  headers: KeyValueMap;
  /** The http/sse API key edited on its own, saved as the `x-api-key` header; an `x-api-key` typed into the advanced `headers` textarea wins over it. */
  apiKey: string;
  envVars: string[];
  bearerTokenEnvVar: string;
  envHttpHeaders: KeyValueMap;
  importMode: McpImportMode;
  jsonInput: string;
};

/** Why an MCP connection test failed, as classified by the server so the form can explain the cause rather than relaying a transport error. */
export type McpConnectionTestFailureReason =
  | 'authFailed'
  | 'notFound'
  | 'unreachable'
  | 'timeout'
  | 'protocolError';

/** The outcome of `POST /api/providers/:provider/mcp/test`: the server's own identification on success, or the classified failure cause. */
export type McpConnectionTestResult =
  | { ok: true; serverInfo: { name: string; version?: string } | null }
  | { ok: false; reason: McpConnectionTestFailureReason; status?: number; detail?: string };

/** The request body sent when creating or updating a provider's MCP server, built from McpFormState so only the fields valid for the chosen transport are included. */
export type UpsertProviderMcpServerPayload = {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  workspacePath?: string;
  command?: string;
  args?: string[];
  env?: KeyValueMap;
  cwd?: string;
  url?: string;
  headers?: KeyValueMap;
  envVars?: string[];
  bearerTokenEnvVar?: string;
  envHttpHeaders?: KeyValueMap;
};

/** Whether the MCP server form is being filled in field by field or pasted in as raw JSON, which selects the form's input mode. */
type McpImportMode = 'form' | 'json';

// ---------------------------

//----------------- PLUGINS ------------

/** An installed CloudCLI plugin's manifest and runtime status (entry point, slot, permissions, enabled and server-running flags); always import this type explicitly from `@/shared/types`, because `Plugin` is also a DOM global and an unimported reference silently resolves to that instead. */
export type Plugin = {
  name: string;
  displayName: string;
  version: string;
  description: string;
  author: string;
  icon: string;
  type: 'react' | 'module';
  slot: 'tab';
  entry: string;
  server: string | null;
  permissions: string[];
  enabled: boolean;
  serverRunning: boolean;
  dirName: string;
  repoUrl: string | null;
  /** 복사하지 않고 연결한 로컬 폴더의 실제 경로. 설치한 플러그인은 null이다. */
  linkedPath: string | null;
};

/** 등록된 프로젝트 폴더에서 찾은, 아직 연결하지 않은 플러그인. 설정의 플러그인 탭이 한 번에 연결할 카드로 보인다. */
export type LinkablePlugin = Pick<Plugin, 'name' | 'displayName' | 'description'> & { path: string };

// ---------------------------

//----------------- PRD EDITOR ------------

/** The PRD document the PRD editor should open, describing either an existing file to load (by path or inline content) or a blank draft to start from. */
export type PrdEditorFile = {
  name?: string;
  path?: string;
  // DB projectId used to resolve the project path when fetching file content.
  projectId?: string;
  content?: string;
  isExisting?: boolean;
};

/** A PRD already stored in a project's TaskMaster docs folder, used to detect filename collisions before saving and to load a previously written PRD. */
export type ExistingPrdFile = {
  name: string;
  content?: string;
  isExisting?: boolean;
  [key: string]: unknown;
};

// ---------------------------

//----------------- PROJECT CREATION WIZARD ------------

/** The one-based index of the step currently shown by the project-creation wizard: 1 configures the workspace, 2 reviews it before creation. */
export type WizardStep = 1 | 2;

/** How the project-creation wizard authenticates a GitHub clone: reuse a 'stored' credential, enter a 'new' token, or use 'none' and rely on public access or an SSH key. */
export type TokenMode = 'stored' | 'new' | 'none';

/** One filesystem directory returned by the browse-filesystem endpoint, used to populate workspace-path autocomplete and the folder browser. */
export type FolderSuggestion = {
  name: string;
  path: string;
  type?: string;
};

/** A stored GitHub token credential as returned by the credentials endpoint, listed so the user can pick which token authenticates a clone. */
export type GithubTokenCredential = {
  id: number;
  credential_name: string;
  is_active: boolean;
};

/**
 * Where a clone lands relative to the folder the user picked.
 *
 * 'direct' 는 고른 폴더 자체가 저장소 루트가 된다(기본값). 'subdirectory' 는 그
 * 아래에 저장소 이름으로 폴더를 하나 더 만든다 — 예전 동작이고, 고른 폴더에
 * 이미 소스가 있을 때 사용자가 고를 수 있는 선택지로만 남아 있다.
 */
export type CloneTargetMode = 'direct' | 'subdirectory';

/** clone 대상 폴더 한 곳의 상태. `/api/projects/clone-preflight` 가 돌려준다. */
export type CloneTargetInspection = {
  path: string;
  exists: boolean;
  isDirectory: boolean;
  isEmpty: boolean;
  entryCount: number;
  sampleEntries: string[];
  hasGitRepository: boolean;
  registeredProjectName: string | null;
};

/** clone 을 시작하기 전에 확인한 대상 폴더 상태 전체. */
export type CloneTargetPreflightResult = {
  repositoryName: string;
  direct: CloneTargetInspection;
  subdirectory: CloneTargetInspection | null;
  requiresConfirmation: boolean;
  recommendedTarget: CloneTargetMode;
};

/** The full set of user-entered values carried across the project-creation wizard's steps, owned by ProjectCreationWizard and passed down to each step. */
export type WizardFormState = {
  workspacePath: string;
  githubUrl: string;
  tokenMode: TokenMode;
  selectedGithubToken: string;
  newGithubToken: string;
  /** 고른 폴더가 비어 있지 않을 때 사용자가 확인 화면에서 바꿀 수 있다. */
  cloneTarget: CloneTargetMode;
  /** clone 을 건너뛰고 폴더만 프로젝트로 등록한다. */
  skipClone: boolean;
  /** 사이드바에 보일 이름. 비우면 폴더 이름을 쓴다. */
  displayName: string;
  /** 넣을 사이드바 그룹. '' 은 그룹 없음, NEW_PROJECT_GROUP 은 새로 만들 그룹. */
  groupId: string;
  /** groupId 가 새 그룹일 때 그 이름. */
  newGroupName: string;
  /** 만들면서 바로 즐겨찾기에 올린다. */
  starred: boolean;
};

// ---------------------------

//----------------- PROJECT WORKSPACE ------------

/** The shared WebSocket connection and its send function, threaded through the workspace tree so descendants can exchange live session messages. */
export type RealtimeProps = {
  ws: WebSocket | null;
  sendMessage: (message: unknown) => boolean;
};

/** Everything the project workspace shell and its regions need from the route: the realtime connection plus the current viewport mode and the router's navigate function. */
export type ProjectWorkspaceShellProps = RealtimeProps & {
  isMobile: boolean;
  navigate: NavigateFunction;
};

// ---------------------------

//----------------- PROVIDER AUTHENTICATION ------------

/** Sign-in state of one LLM provider CLI - whether it is authenticated, the account email and method, plus in-flight loading and error state - polled by the provider-auth module and rendered by the settings and onboarding account views. */
export type ProviderAuthStatus = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error: string | null;
  loading: boolean;
};

/** The authentication state of every CLI provider at once, keyed by LLMProvider, so onboarding and settings can render each provider's connected, loading and error state from one object returned by useProviderAuthStatus. */
export type ProviderAuthStatusMap = Record<LLMProvider, ProviderAuthStatus>;

/**
 * A provider's sign-in state reduced to the one thing its colour should say:
 * connected, disconnected, still being checked, or broken. Derive it with
 * `readProviderConnectionTone` and look the colours up in
 * `PROVIDER_CONNECTION_TONES` so every screen paints the same state the same
 * way, regardless of which CLI it belongs to.
 */
export type ProviderConnectionTone = 'connected' | 'disconnected' | 'checking' | 'error';

// ---------------------------

//----------------- QUICK SETTINGS PANEL ------------

/** Identifier of a boolean user preference exposed in the quick settings panel; use it as the key when reading or writing one preference. */
export type PreferenceToggleKey =
  | 'showRawParameters'
  | 'showThinking'
  | 'sendByCtrlEnter'
  | 'voiceEnabled';

/** The full set of quick settings booleans keyed by PreferenceToggleKey, held together so the panel can read every toggle from one object. */
export type QuickSettingsPreferences = Record<PreferenceToggleKey, boolean>;


/** Inline style for the quick settings drag handle, produced by the drag hook from the stored handle position and applied by the handle component. */
export type QuickSettingsHandleStyle = CSSProperties;

// ---------------------------

//----------------- SETTINGS ------------

/** The per-provider agent context the agents settings tab builds once and hands to each of its sections. */
export type AgentContextByProvider = Record<AgentProvider, AgentContext>;

/** The per-provider data the agents settings tab hands to its sections: that provider's auth status and the callback that starts its login flow. */
export type AgentContext = {
  authStatus: ProviderAuthStatus;
  onLogin: () => void;
};

/** Identifier of a top-level section in the settings dialog; use it whenever a tab is stored, compared or requested so deep links, the sidebar and the command palette all agree on the same set of names. */
export type SettingsMainTab = 'agents' | 'appearance' | 'git' | 'api' | 'voice' | 'usage' | 'tasks' | 'browser' | 'notifications' | 'telegram' | 'plugins' | 'skills' | 'update' | 'remote';

/** The coding-agent CLI a settings screen is configuring, aliasing LLMProvider so agent-scoped settings read as being about an agent rather than a chat model. */
export type AgentProvider = LLMProvider;

/** What the agents settings tab can have open: one CLI provider, or the list of models served from this computer, which run through Claude Code and so are not a provider of their own. */
export type AgentSettingsTarget = AgentProvider | 'local';

/** Local model servers the settings screen knows how to connect. */
export type LocalServerKind = 'omlx' | 'ollama' | 'llamacpp';

/** A model on a local server that was connected as a Claude account; `contextWindow` is null when the server does not report it. */
export type ClaudeLocalModel = {
  /** What replies are headed with: the name the user gave it, or a shortened model id. */
  name: string;
  server: LocalServerKind;
  baseUrl: string;
  model: string;
  contextWindow: number | null;
};

/** One registered Claude config home. `local` is set when it points at a local model instead of a signed-in account. */
export type ClaudeAccount = {
  id: string;
  label: string;
  /** `null` 은 `CLAUDE_CONFIG_DIR` 미설정 — 기본 `~/.claude`. */
  configDir: string | null;
  local?: ClaudeLocalModel | null;
};

/** One category of per-agent configuration in the agents settings tab (account, permissions, MCP servers or skills); use it to key which panel the tab renders. */
export type AgentCategory = 'account' | 'permissions' | 'mcp' | 'skills';

/** One tab of the local-model settings: the connected models, one per server to connect and tune its models, and the shared instructions. */
export type LocalModelCategory = 'models' | LocalServerKind | 'instructions';


/** How much Codex may do without asking, from prompting on every edit to bypassing permission checks entirely; persisted as the Codex agent's permission setting. */
export type CodexPermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions';

/** A project as the settings dialog needs it - a required identifier in `name` plus optional display name and paths - passed down to the MCP and skills panels so they can scope configuration to a project. */
export type AgentSettingsProject = {
  name: string;
  displayName?: string;
  fullPath?: string;
  path?: string;
};

/** Claude's persisted permission settings: the allowed and disallowed tool patterns and whether permission prompts are skipped; read and written as one unit by the settings controller. */
export type ClaudePermissionsState = {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
};

/** The user's notification settings, grouped into delivery channels (in-app, web push, desktop, sound) and the events that trigger them; mirrors the payload of the notification preferences API. */
export type NotificationPreferencesState = {
  channels: {
    inApp: boolean;
    webPush: boolean;
    desktop: boolean;
    sound: boolean;
  };
  events: {
    actionRequired: boolean;
    stop: boolean;
    error: boolean;
  };
};

/** Cursor's persisted permission settings: the allowed and disallowed command patterns and whether permission prompts are skipped; read and written as one unit by the settings controller. */
export type CursorPermissionsState = {
  allowedCommands: string[];
  disallowedCommands: string[];
  skipPermissions: boolean;
};

/** The code editor display preferences shown in the appearance tab (word wrap, minimap, line numbers and font size), stored together as one server-backed `codeEditorSettings` preference. */
export type CodeEditorSettingsState = {
  wordWrap: boolean;
  showMinimap: boolean;
  lineNumbers: boolean;
  fontSize: string;
};

/** 텔레그램 브리지 설정을 설정 화면이 읽는 형태. 서버가 `GET/PUT /api/telegram/settings` 로 돌려주는 것과 같은 모양이며, `botToken` 은 언제나 마스킹된 값이다(평문은 프론트로 오지 않는다). */
/**
 * 폰에서 보낸 작업에 얼마나 허용할지.
 *
 * 승인 창은 붙어 있는 브라우저에만 그려진다. 폰에는 아무것도 뜨지 않은 채
 * 시간이 지나 거부로 끝나므로, `ask` 로 두면 폰에서는 읽기조차 사실상 막힌다.
 * `read` 가 그 사이다 — 훑어보는 것은 되고, 바꾸려 하면 멈춰 선다.
 */
export type TelegramPermissionMode = 'ask' | 'read' | 'full';

export type TelegramSettingsState = {
  /** 꺼 두면 토큰이 있어도 브리지를 켜지 않는다. */
  enabled: boolean;
  /** 마스킹된 토큰(`123456:••••••••`). 저장된 토큰이 없으면 빈 문자열. */
  botToken: string;
  /** 저장된 토큰이 있는지. `botToken` 이 마스킹 값이라 길이로 판단할 수 없어 서버가 따로 알려준다. */
  hasToken: boolean;
  /** 브리지가 메시지를 받아들이는 chat id 화이트리스트. 비어 있으면 서버가 브리지를 켜지 않는다. */
  allowedChatIds: number[];
  /** 값이 `.env` 에서 왔는지. 화면에 "환경변수로 설정된 값" 배지를 띄울 때 쓴다. */
  fromEnvironment: boolean;
  /** 지금 폴링 중인지. 저장 직후 브리지가 재시작되므로 저장 응답의 값이 최신이다. */
  running: boolean;
  /** 마지막 연결 확인에서 받아 둔 봇 이름. 확인한 적이 없으면 null. */
  botUsername: string | null;
  /** 폰에서 보낸 작업에 얼마나 허용할지. */
  permissionMode: TelegramPermissionMode;
  /**
   * 켜 두면 넘기기(핸드오프)를 켜지 않은 대화도, 룸 라운드도 끝날 때마다 완료
   * 알림이 온다. 세션은 마지막 답까지 담아 보내고, 룸은 "끝났다"는 사실만
   * 보낸다(누가 뭐라 답했는지는 화면에서 보면 된다).
   */
  notifyOnCompletion: boolean;
};

/** `PUT /api/telegram/settings` 에 올리는 변경분. 사용자가 건드린 항목만 담는다 — 특히 토큰 입력칸을 건드리지 않았으면 `botToken` 은 아예 넣지 않는다. */
export type TelegramSettingsUpdate = {
  botToken?: string;
  allowedChatIds?: number[];
  enabled?: boolean;
  permissionMode?: TelegramPermissionMode;
  notifyOnCompletion?: boolean;
};

/** `POST /api/telegram/test` 의 응답. 성공하면 봇 이름이, 실패하면 이유가 온다. */
export type TelegramTestResult = {
  ok: boolean;
  botUsername?: string | null;
  error?: string;
};

/** 설정의 "텔레그램에서 열기" 연결 상태. 서버 `/api/telegram/pairing` 이 돌려준다. */
export type TelegramPairingStatus = {
  state: 'idle' | 'waiting' | 'paired' | 'expired';
  link: string | null;
  expiresAt: number | null;
  chat: { id: number; name: string | null } | null;
};

/** `GET /api/telegram/discover-chats` 가 돌려주는 대화 하나. 봇이 받아 둔 메시지에서 뽑아낸 것이라, 봇에게 말을 건 적이 있는 상대만 나온다. */
export type TelegramDiscoveredChat = {
  /** 화이트리스트에 넣을 값. 그룹이면 음수다. */
  chatId: number;
  /** 사람 이름(성+이름) 또는 그룹 제목. 알 수 없으면 빈 문자열. */
  name: string;
  /** `@` 없이. username 을 설정하지 않은 계정이면 빈 문자열. */
  username: string;
  /** 이 대화의 마지막 메시지(앞부분만). 목록에서 자기 것을 알아보는 단서다. */
  lastText: string;
  /** 개인 대화가 아니라 그룹·채널인지. */
  isGroup: boolean;
};

/** `GET /api/telegram/discover-chats` 의 응답. `bridgeRunning` 이 true 면 브리지가 폴링을 붙들고 있어 목록을 읽지 못한 것이므로, 목록이 비어 있어도 "메시지를 보내세요"가 아니라 "브리지를 끄세요"를 안내해야 한다. */
export type TelegramChatDiscovery = {
  chats: TelegramDiscoveredChat[];
  bridgeRunning: boolean;
};

// ---------------------------

//----------------- TEAM ROOMS ------------

/** One AI member of a team room: a real ai-cli session plus the name, role and prompt it speaks under. `isOrigin` marks the session the room was created from, `isHost` the current leader (방장). */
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
  /** 세션이 생기기 전에 고른 등록된 Claude 계정 id. 세션이 생긴 뒤에는 바뀌지 않는다. */
  claudeAccountId: string | null;
  /** Set when a local model answers; `provider` is still `claude`, so show `localModel.name` and pick the logo with `getAgentMark`. */
  localModel?: SessionLocalModel;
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
  /** 룸으로 바뀐 원래 대화. 룸이 이 세션에 붙어 있어 뺄 수 없다. */
  isOrigin: boolean;
  /** Permission preset this participant's turns run with; the room's preset unless set per participant. */
  permissionMode: RoomPermissionMode;
};

/** One file the user attached to a room message, in the same shape as a chat attachment; it rides along on the participants' turns. */
export type RoomAttachment = {
  path: string;
  name?: string;
  mimeType?: string;
  size?: number;
};

/** One persisted entry of a room's shared timeline; `speaker` is `'user'` or the participantId that wrote it, and `sessionId` points at the participant session that produced it. */
export type RoomMessage = {
  id: number;
  roomId: string;
  speaker: string;
  text: string;
  status: 'complete' | 'aborted' | 'error';
  sessionId: string | null;
  /** Files attached to a user message; always empty on participant replies. */
  attachments: RoomAttachment[];
  /** A reply's last message (its conclusion); `text` also holds what was said while working. Null on user messages and older replies. */
  finalText: string | null;
  /** Where the reply handed the turn, shown at its foot as "→ @name" or "done". */
  handoff: RoomMessageHandoff | null;
  /** What kind of reply this is; null on user messages and older replies. */
  turnKind: RoomTurnKind | null;
  /** The job the lead handed out, on a `task` reply only. */
  task: RoomTask | null;
  createdAt: string;
};

/** Kind of participant reply: a normal turn, a plan that splits the work, a task done alongside others, a short comment on someone's reply, or the lead's summary of the tasks. */
export type RoomTurnKind = 'reply' | 'plan' | 'task' | 'comment' | 'summary';

/** One job the lead handed a participant; while several work at once only the `canEdit` one may change files. */
export type RoomTask = {
  text: string;
  canEdit: boolean;
};

/** The next turn a participant reply pointed at with its last line; null on the message when it had none. */
export type RoomMessageHandoff =
  | { kind: 'done' }
  | { kind: 'pass' }
  | { kind: 'mention'; participantId: string }
  /** 마지막 줄에 이름만 여럿 적어 동시에 부른 참가자들. */
  | { kind: 'group'; participantIds: string[] };

/** The server's live view of a room's turn loop: who is speaking now and how many automatic turns have run, broadcast as `room_state` frames. */
export type RoomRuntimeState = {
  status: 'idle' | 'running';
  /** First of the participants working now; the full lists follow. */
  activeParticipantId: string | null;
  activeSessionId: string | null;
  /** Everyone working now; several when the lead split the work. */
  activeParticipantIds: string[];
  activeSessionIds: string[];
  /** What the room is doing, shown as "working in parallel", "hearing opinions" and so on. */
  phase: RoomPhase;
  turnCount: number;
  maxAutoTurns: number;
  pendingUserMessage: boolean;
  /** The last of the waiting messages; the one the room view shows and can cancel. */
  pendingMessageId?: number | null;
  /** Participants shrinking their context apart from the turns; set when only the idle ones are compacted mid-round. */
  compactingParticipantIds?: string[];
  /** Grows with every state the server builds, so a late REST reply cannot roll back a newer `room_state` frame. */
  revision?: number;
};

/** What a room is doing: resting, one participant's turn, split work in parallel, gathering opinions, or the lead summarising. */
export type RoomPhase = 'idle' | 'turn' | 'working' | 'discussing' | 'summarizing';

/** Permission preset a room applies to every participant run: ask before tools, read-only, or full access. */
export type RoomPermissionMode = 'ask' | 'read' | 'full';

/** Everything the room view needs in one fetch: room settings, members, persisted timeline and runtime state. */
export type RoomDetail = {
  room: {
    roomId: string;
    hostSessionId: string;
    projectPath: string;
    permissionMode: RoomPermissionMode;
    maxAutoTurns: number;
    /** Whether the lead splits the work and the assignees work at the same time. */
    splitWork: boolean;
    /** Whether the other participants add a short opinion after each reply. */
    discussion: boolean;
    /** Whether only the participants the host calls answer; their reply goes back to the host. */
    hostLed: boolean;
    /** Whether a participant session compacts itself before its turn once its context fills up. */
    autoCompact: boolean;
    /** 자동 압축 턴 기준. 지난번에 줄인 뒤로 이만큼 차례가 돌면 줄인다. 0 이면 끔. */
    autoCompactEveryTurns: number;
    /** 자동 압축 토큰 기준. 맥락에 이만큼 차면 줄인다. 0 이면 맥락 창의 60%. */
    autoCompactTokens: number;
    /** Whether Telegram gets a ping once a round fully finishes (not per participant turn). */
    notifyTelegram: boolean;
    createdAt: string;
  };
  participants: RoomParticipant[];
  /** Members who left; kept only to name their earlier timeline entries. */
  formerParticipants: RoomParticipant[];
  /** Only the most recent messages; `hasOlderMessages` says whether more come before them. */
  messages: RoomMessage[];
  /** Whether messages older than `messages` exist and can be loaded on demand. */
  hasOlderMessages?: boolean;
  state: RoomRuntimeState;
};

/** Lightweight per-room summary listed by `GET /api/rooms`, used to badge room sessions in the sidebar and to decide whether a session opens as a room. */
export type RoomIndexEntry = {
  roomId: string;
  hostSessionId: string;
  participants: Array<Pick<RoomParticipant, 'participantId' | 'sessionId' | 'provider' | 'localModel' | 'displayName' | 'roleName' | 'isHost'>>;
};

/** The identity a new participant is invited with, sent when creating a room or adding a member. */
export type RoomParticipantInput = {
  provider: string;
  model?: string | null;
  displayName: string;
  roleName: string;
  rolePrompt?: string;
  persona?: string;
  /**
   * `standby` (the default) only puts the member on the roster: no session is
   * created until someone calls them by name. `active` joins the room right
   * away and takes a turn in every round, the way invites used to work.
   */
  status?: 'active' | 'standby';
};

/** Body of `POST /api/rooms`: converts the host session into a room and adds the first invitee. */
export type CreateRoomInput = {
  hostSessionId: string;
  /** `model`·`claudeAccountId` 는 아직 한 번도 돌지 않은 새 세션일 때만 적용된다. */
  host?: { displayName?: string; roleName?: string; rolePrompt?: string; persona?: string; model?: string | null; claudeAccountId?: string | null };
  /** 새 대화로 여는 룸은 방장 혼자서도 시작할 수 있어 비워 둘 수 있다. */
  participant?: RoomParticipantInput;
};

// ---------------------------

//----------------- SETTINGS CREDENTIALS ------------

/** One stored CloudCLI API key as the server returns it, in snake_case, including its masked key, creation and last-used timestamps and active flag; render it, do not rebuild it. */
export type ApiKeyItem = {
  id: string;
  key_name: string;
  api_key: string;
  created_at: string;
  last_used?: string | null;
  is_active: boolean;
};

/** A freshly issued API key in camelCase, the only time the full secret is available; show it once and then fall back to the stored ApiKeyItem. */
export type CreatedApiKey = {
  id: string;
  keyName: string;
  apiKey: string;
  createdAt?: string;
};

/** One stored GitHub credential as the server returns it, in snake_case, carrying its name, optional description, creation timestamp and active flag - never the token itself. */
export type GithubCredentialItem = {
  id: string;
  credential_name: string;
  description?: string | null;
  created_at: string;
  is_active: boolean;
};

// ---------------------------

//----------------- SHELL ------------

/** Handle returned when touch text-selection is installed on an xterm terminal; call updateHandles after the terminal reflows and dispose when tearing the terminal down. */
export type MobileTerminalSelectionManager = {
  dispose: () => void;
  updateHandles: () => void;
};

// ---------------------------

//----------------- SIDEBAR ------------

/** The complete project-list state and callback bundle the sidebar assembles once and threads down through its project list, project rows and session rows. */
/**
 * What a session row needs to draw its state and act on the session, named once
 * so the two lists that render a row — Projects and Conversations — cannot fall
 * out of step, and so a call site passes one prop instead of nine.
 *
 * SidebarProjectListProps composes it rather than restating it; it was already
 * carrying every member.
 */
export type SessionRowActions = {
  /** The rename currently open anywhere in the sidebar, or null. */
  activeRename: ActiveSidebarRename | null;
  /** Sessions with a run in flight: they show a spinner and hide destructive actions. */
  activeSessions: ReadonlySet<string>;
  /** Sessions waiting on the user, which show the amber dot. */
  attentionSessionIds: ReadonlySet<string>;
  onRenameDraftChange: (draft: string) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectId: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  /** Branches a session into an independent one. Rows hide it for providers that cannot. */
  onForkSession?: (session: SessionWithProvider) => void;
  /** Opens the project picker that moves a session elsewhere. Rows hide it for providers that cannot. */
  onMoveSession?: (session: SessionWithProvider) => void;
};

export type SidebarProjectListProps = SessionRowActions & {
  projects: Project[];
  filteredProjects: Project[];
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  isLoading: boolean;
  loadingProgress: LoadingProgress | null;
  expandedProjects: Set<string>;
  initialSessionsLoaded: Set<string>;
  currentTime: Date;
  deletingProjects: Set<string>;
  tasksEnabled: boolean;
  mcpServerStatus: MCPServerStatus;
  getProjectSessions: (project: Project) => SessionWithProvider[];
  /**
   * 프로젝트 행에 그릴 마지막 대화 시각(ISO). 꺼 둔 CLI 의 세션은 빠진다.
   * 행이 memo 경계를 유지하도록 여기서 문자열 하나로 풀어서 넘긴다.
   */
  getProjectLastActivity: (project: Project) => string;
  /**
   * 설정에서 꺼 둔 CLI 가 있어 `getProjectSessions` 가 세션을 걸러내고 있는지.
   * 행 개수 배지가 서버의 전체 개수 대신 실제로 보이는 개수를 쓰도록 하는 데 쓴다.
   */
  hasHiddenProviders: boolean;
  onLoadMoreSessions: (projectId: string) => void;
  loadingMoreProjects: Set<string>;
  forceExpanded?: boolean;
  isProjectStarred: (projectName: string) => boolean;
  onToggleProject: (projectName: string) => void;
  onProjectSelect: (project: Project) => void;
  onToggleStarProject: (projectName: string) => void;
  onStartEditingProject: (project: Project) => void;
  onCancelEditingProject: () => void;
  onSaveProjectName: (projectId: string, nextName: string) => void;
  /** 이름과 홈 경로를 한 화면에서 고치는 프로젝트 설정 모달을 연다. */
  onOpenProjectSettings: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onNewSession: (project: Project) => void;
  t: TFunction;
};

/** The ordering applied to the project list, either alphabetically by name or by most recent activity, persisted alongside the user's appearance settings. */
export type ProjectSortOrder = 'name' | 'date';

/** Which list the sidebar is currently showing: projects, conversation search results, running sessions or archived items. */
export type SidebarSearchMode = 'projects' | 'conversations' | 'running' | 'archived';

/** A Project narrowed to the archived state so archived entries can be listed and restored without being mistaken for active projects. */
export type ArchivedProjectListItem = Project & { isArchived: true };

/** A ProjectSession whose LLM provider has been resolved into the required __provider field, so list rendering never has to re-derive it. */
export type SessionWithProvider = ProjectSession & {
  __provider: LLMProvider;
};

/** One archived session as returned by the archive API, carrying its own project identity because the owning project may itself be archived. */
export type ArchivedSessionListItem = {
  sessionId: string;
  provider: LLMProvider;
  /** Set when a local model answers; `provider` is still `claude`, so show `localModel.name` and pick the logo with `getAgentMark`. */
  localModel?: SessionLocalModel;
  projectId: string | null;
  projectPath: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isProjectArchived: boolean;
};

/** The subset of archived-session fields needed to render a recent-conversations row and reopen the session it points at. */
export type RecentConversationListItem = Pick<
  ArchivedSessionListItem,
  'sessionId' | 'provider' | 'localModel' | 'projectId' | 'projectDisplayName' | 'sessionTitle' | 'lastActivity'
> & Pick<ProjectSession, 'isPinned' | 'forkedFromSessionId'>;

/**
 * 고정 목록(`GET /api/providers/sessions/pinned`) 한 줄. 대화 탭의 "고정" 칸이 그대로
 * 그리고, 프로젝트 트리는 페이지 밖의 고정 대화를 조상 정보로 제 부모 아래에 붙인다.
 */
export type PinnedConversationListItem = RecentConversationListItem & Pick<ProjectSession, 'forkAncestors'>;

/**
 * The rename the sidebar currently has open, if any.
 *
 * One value rather than two id/draft pairs, so a project and a session cannot
 * both be mid-rename, and rows can be handed a resolved `isEditing` instead of
 * the raw id — a keystroke then only invalidates the row being renamed.
 *
 * A session rename carries the project that owns it so SidebarProjectList can
 * decide in O(1) which project row the draft belongs to. Without it every row
 * has to be handed the whole value and a keystroke invalidates all of them.
 */
export type ActiveSidebarRename =
  | { target: 'project'; id: string; draft: string }
  | { target: 'session'; id: string; projectId: string; draft: string };

/**
 * The sidebar's pending delete confirmation. One value rather than a pair of
 * nullable states, so a project dialog and a session dialog cannot both be
 * open — they are portalled at the same z-index and would stack. The project
 * variant carries the session count the dialog warns with.
 */
/** A session the user chose to move, held while the sidebar's project picker is open; `fromProjectId` is left out of the choices. */
export type PendingSessionMove = {
  sessionId: string;
  sessionTitle: string;
  provider: LLMProvider;
  fromProjectId: string | null;
};

export type PendingSidebarDeletion =
  | { kind: 'project'; project: Project; sessionCount: number }
  | { kind: 'session'; sessionId: string; sessionTitle: string; isArchived: boolean };

/** Whether a TaskMaster MCP server is present and configured for a project, or null while that status is still unknown. */
export type MCPServerStatus = {
  hasMCPServer?: boolean;
  isConfigured?: boolean;
} | null;

// Retained as `name` for backwards compatibility with existing settings
// consumers; the value is populated from `projectId` by normalizeProjectForSettings.
export type SettingsProject = {
  name: string;
  displayName: string;
  fullPath: string;
  path?: string;
};

// ---------------------------

//----------------- SIDEBAR SEARCH ------------

/** Full result set of a conversation search, combining per-project message matches, session-title matches, the total match count and the query that produced them. */
export type ConversationSearchResults = {
  results: ConversationProjectResult[];
  titleResults: SessionTitleSearchResult[];
  totalMatches: number;
  query: string;
};

/** Progress of an in-flight conversation search, reported as the number of projects scanned out of the total so the UI can show how far the scan has got. */
export type SearchProgress = {
  scannedProjects: number;
  totalProjects: number;
};

/** One session whose title matched a conversation search, carrying enough project and session identity to open that session directly. */
export type SessionTitleSearchResult = {
  sessionId: string;
  provider: string;
  /** Set when a local model answers; `provider` is still `claude`, so show `localModel.name` and pick the logo with `getAgentMark`. */
  localModel?: SessionLocalModel;
  projectId: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  lastActivity: string | null;
};

/** All conversation matches found inside a single project during a search, grouped so the results can be rendered under one project heading. */
export type ConversationProjectResult = {
  // Emitted by the provider search service so the sidebar can map a
  // match back to the Project in its current state by projectId.
  projectId: string | null;
  projectName: string;
  projectDisplayName: string;
  sessions: ConversationSession[];
};

/** One session within a ConversationProjectResult, pairing the session's summary with the individual message matches found in it. */
type ConversationSession = {
  sessionId: string;
  sessionSummary: string;
  provider?: string;
  matches: ConversationMatch[];
};

/** A single matching message from a conversation search, holding the author role, the surrounding snippet and the ranges to highlight inside that snippet. */
type ConversationMatch = {
  role: string;
  snippet: string;
  highlights: SnippetHighlight[];
  timestamp: string | null;
  provider?: string;
  messageUuid?: string | null;
};

/** A start/end character range within a search-result snippet that should be visually marked as the matched text. */
type SnippetHighlight = {
  start: number;
  end: number;
};

// ---------------------------

//----------------- PROVIDER SKILLS ------------

/** The LLM provider whose skills are being listed, uploaded or deleted; use it to target the provider-specific skills endpoints. */
export type SkillsProvider = LLMProvider;

/** Where a skill was discovered - the user's home directory, a project, a plugin, the repository, an admin location, or the built-in system set - used to group, order and label skills and to decide whether one can be deleted. */
export type SkillsScope = 'user' | 'project' | 'plugin' | 'repo' | 'admin' | 'system';

/** A project workspace whose skills can be listed or added to, identified by `projectId` with optional display name and path; passed into the skills settings UI as the list of selectable project scopes. */
export type SkillsProject = {
  projectId: string;
  displayName?: string;
  fullPath?: string;
  path?: string;
};

/** One skill available to a provider, carrying its slash command, description, originating scope and source path plus the owning plugin or project when it came from one. */
export type ProviderSkill = {
  provider: SkillsProvider;
  name: string;
  description: string;
  command: string;
  scope: SkillsScope;
  sourcePath: string;
  pluginName?: string;
  pluginId?: string;
  projectDisplayName?: string;
  projectPath?: string;
};

/** A CLI whose skills can be switched on and off from the settings' skill library. */
export type SkillCli = 'claude' | 'codex';

/** One row of the settings' skill library. Links that point at the same folder are merged into one row, whose `id` is that folder (or `cli:name` for skills that ship with a CLI). */
export type LibrarySkill = {
  id: string;
  name: string;
  description: string;
  origin: 'user' | 'folder' | 'bundled';
  /** The folder the skill belongs to when `origin` is 'folder'. */
  folder?: string;
  path?: string;
  /** False for skills owned by a CLI or another app, which are shown but not edited. */
  editable: boolean;
  providers: SkillCli[];
  /** CLIs that can use the skill in every project: 'link' can be undone here, 'source' is the original itself. */
  everywhere: Partial<Record<SkillCli, 'source' | 'link'>>;
};

/** The skill library response: every skill, the folders a new one can be created in, and the CLIs that did not answer. */
export type SkillLibraryListing = {
  skills: LibrarySkill[];
  folders: string[];
  unavailable: SkillCli[];
};

/** A skill's editable text plus the names of the files that ship beside its SKILL.md. */
export type SkillContent = {
  name: string;
  description: string;
  body: string;
  files: string[];
};

/** One skill to upload, holding its SKILL.md content, the directory and file names to write it under, and any accompanying base64-encoded support files. */
export type ProviderSkillCreateEntryPayload = {
  content: string;
  directoryName?: string;
  fileName?: string;
  files?: Array<{
    relativePath: string;
    content: string;
    encoding: 'base64';
  }>;
};

// ---------------------------

//----------------- TASK MASTER ------------

/** Identifier of a TaskMaster task or subtask, which TaskMaster may emit as either a number or a string. */
export type TaskId = string | number;

/** One task as returned by TaskMaster, including its status, priority, dependencies, implementation details and nested subtasks. */
export type TaskMasterTask = {
  id: TaskId;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  details?: string;
  testStrategy?: string;
  parentId?: TaskId;
  dependencies?: TaskId[];
  subtasks?: TaskMasterTask[];
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
};

/** A minimal pointer to a task, used by callbacks that only need its id and title rather than the full task record. */
export type TaskReference = {
  id: TaskId;
  title?: string;
  [key: string]: unknown;
};

/** A task handed to a click handler, which may be either a complete TaskMasterTask or a lightweight TaskReference. */
export type TaskSelection = TaskMasterTask | TaskReference;

/** A product-requirements document in a project's TaskMaster directory, used both for listing PRDs and for editing their content. */
export type PrdFile = {
  name: string;
  content?: string;
  isExisting?: boolean;
  modified?: string;
  created?: string;
  path?: string;
  size?: number;
  [key: string]: unknown;
};

/** The TaskMaster section of a project record, describing whether the project has been initialised and the status metadata TaskMaster reports for it. */
export type TaskMasterProjectInfo = {
  hasTaskmaster?: boolean;
  status?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

/** A Project augmented with the flattened TaskMaster fields (configured flag, status and task counts) that the task board and its callers read directly. */
export type TaskMasterProject = Project & {
  taskMasterConfigured?: boolean;
  taskMasterStatus?: string;
  taskCount?: number;
  completedCount?: number;
  taskmaster?: TaskMasterProjectInfo;
};




/** The layout the task board is currently rendering: kanban columns, a flat list, or a grid. */
export type TaskBoardView = 'kanban' | 'list' | 'grid';

/** The task field the board is currently sorted by. */
export type TaskBoardSortField = 'id' | 'title' | 'status' | 'priority' | 'updated';

/** The direction of the task board's current sort, ascending or descending. */
export type TaskBoardSortOrder = 'asc' | 'desc';

/** One column of the kanban board, pairing its status and display colours with the tasks that belong to it. */
export type TaskKanbanColumn = {
  id: string;
  title: string;
  status: string;
  color: string;
  headerColor: string;
  tasks: TaskMasterTask[];
};

/** A TaskMaster task's lifecycle state; the known values are enumerated and the string fallback tolerates statuses added by newer TaskMaster releases. */
type TaskStatus =
  | 'pending'
  | 'in-progress'
  | 'done'
  | 'review'
  | 'blocked'
  | 'deferred'
  | 'cancelled'
  | string;

/** A TaskMaster task's priority; high, medium and low are the known values and the string fallback tolerates anything else TaskMaster emits. */
type TaskPriority = 'high' | 'medium' | 'low' | string;

//----------------- CHAT CHARTS ------------

/** AI 가 답변에 차트를 얼마나 쉽게 쓸지. 설정 화면이 고르고 서버가 안내문을 고르는 데 쓴다. */
export type ChartFrequency = 'less' | 'normal' | 'more';

/** 사용자 설정 `chartSettings` 의 모양. `useChartSettings` 로 읽고 쓴다. */
export type ChartSettings = {
  enabled: boolean;
  frequency: ChartFrequency;
};

/** 답변 속 ```chart 블록을 읽어 그릴 수 있게 다듬은 값. charts 모듈의 파서가 만들고 블록과 캔버스가 그린다. */
export type ChartSpec = {
  type: 'bar' | 'line' | 'area' | 'pie';
  title?: string;
  unit?: string;
  labels: string[];
  /** `data` 는 `labels` 와 길이가 같고, 값이 없는 자리는 null 이다. 이름은 서로 겹치지 않는다. */
  series: { name: string; data: (number | null)[] }[];
  stacked: boolean;
  horizontal: boolean;
  /** false 면 계열이 너무 많아 색으로 구분되지 않으므로 표로만 보인다. */
  drawable: boolean;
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
