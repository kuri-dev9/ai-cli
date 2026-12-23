import {
  expireAuthSession,
  getStoredAuthToken,
  storeAuthToken,
} from '@/shared/authToken';
import { IS_PLATFORM } from '@/shared/utils';
import { readVoiceConfig, voiceConfigHeaders } from '@/shared/voiceConfig';
import type {
  CreateRoomInput,
  LocalServerKind,
  RoomParticipantInput,
  RoomPermissionMode,
  TelegramSettingsUpdate,
} from '@/shared/types';

// Headers are a plain record rather than the full `HeadersInit` union so the
// defaults below can be merged with a caller's headers by spreading.
export type ApiRequestOptions = Omit<RequestInit, 'headers'> & {
  headers?: Record<string, string>;
};

// Utility function for authenticated API calls
export const authenticatedFetch = (
  url: string,
  options: ApiRequestOptions = {},
): Promise<Response> => {
  const token = getStoredAuthToken();

  const defaultHeaders: Record<string, string> = {};

  // Only set Content-Type for non-FormData requests
  if (!(options.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
  }

  if (!IS_PLATFORM && token) {
    defaultHeaders['Authorization'] = `Bearer ${token}`;
  }

  return fetch(url, {
    ...options,
    headers: {
      ...defaultHeaders,
      ...options.headers,
    },
  }).then((response) => {
    const refreshedToken = response.headers.get('X-Refreshed-Token');
    if (refreshedToken) {
      storeAuthToken(refreshedToken);
    }
    if (response.headers.get('X-Auth-Error')) {
      expireAuthSession();
    }
    return response;
  });
};

// ─── Request helpers ────────────────────────────────────────────────────────
// Every endpoint below goes through these so verb, JSON encoding and query
// serialization stay consistent across the whole frontend.

type QueryValue = string | number | boolean | null | undefined | readonly string[];

// Serializes a query object into `?a=1&b=2` (or an empty string). Empty and
// `false` values are dropped so optional flags can be passed unconditionally.
const query = (params: Record<string, QueryValue>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '' || value === false) {
      continue;
    }
    // 배열은 같은 키를 반복해서 보낸다(`?k=a&k=b`). 경로처럼 쉼표가 들어갈 수
    // 있는 값을 한 문자열로 이어 붙이면 서버가 다시 나눌 수 없다.
    if (Array.isArray(value)) {
      for (const item of value) {
        search.append(key, item);
      }
      continue;
    }
    search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
};

/**
 * Reads a `{ success, error, details }` envelope response, throwing the server's
 * message when the request failed.
 *
 * Endpoints return a bare Response, so call sites unwrap it themselves. Most do
 * so in ways that differ deliberately (bare casts where the caller inspects the
 * payload, abort-aware reads in the git panel); this is the shared form for
 * callers that want a failed request to throw.
 */
export class ApiRequestError extends Error {
  readonly code?: string;
  readonly details?: unknown;
  readonly status: number;

  constructor(message: string, options: { code?: string; details?: unknown; status: number }) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = options.code;
    this.details = options.details;
    this.status = options.status;
  }
}

/**
 * Reads a `{ success, error, details }` envelope response, throwing an
 * ApiRequestError carrying the server's machine-readable error code when one
 * is present. Accepts both legacy string envelopes (`error: 'message'`) and
 * the structured AppError envelope (`error: { code, message, details }`).
 */
export async function readApiJson<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok || data.success === false) {
    const raw = data.error ?? data.details;
    const payload = raw && typeof raw === 'object' ? raw : {};
    const message = (typeof raw === 'string' ? raw : payload?.message) || data.details || `Request failed (${response.status})`;
    throw new ApiRequestError(message, {
      code: typeof payload?.code === 'string' ? payload.code : undefined,
      details: payload?.details ?? data.details,
      status: response.status,
    });
  }
  return data as T;
}
const get = (url: string, options: ApiRequestOptions = {}) => authenticatedFetch(url, options);

const withBody =
  (method: string) =>
    (url: string, body?: unknown, options: ApiRequestOptions = {}) =>
      authenticatedFetch(url, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...options,
      });

const post = withBody('POST');
const put = withBody('PUT');
const patch = withBody('PATCH');
const del = withBody('DELETE');

// ─── URL builders ───────────────────────────────────────────────────────────
// Exported for the consumers that cannot go through `authenticatedFetch`:
// `EventSource` and `XMLHttpRequest` need a bare URL.

/**
 * Persisted messages for one session. Omitting `limit` requests the whole
 * transcript; passing one always pairs it with an explicit offset so automatic
 * refreshes can never accidentally become an unbounded transcript request.
 */
export const sessionMessagesUrl = (
  sessionId: string,
  { limit = null, offset = 0 }: { limit?: number | null; offset?: number } = {},
): string => {
  const base = `/api/providers/sessions/${encodeURIComponent(sessionId)}/messages`;
  return limit === null || limit === undefined
    ? base
    : `${base}${query({ limit, offset: offset ?? 0 })}`;
};

const fileContentPath = (projectId: string, filePath: string) =>
  `/api/file-tree/projects/${projectId}/files/content${query({ path: filePath })}`;

/**
 * Bare URL for a playable media file, for `<audio>`/`<video>` `src`.
 *
 * A media element cannot send the auth header, so the token rides in the query
 * string the same way `EventSource` and the WebSocket URLs already do. Handing
 * the element a URL (instead of a pre-fetched blob) is what lets the browser
 * start playing after a few hundred KB and seek with a ranged request, rather
 * than transferring the whole track first — which matters over a network.
 *
 * Returns null when there is no usable token, so callers can surface an error
 * instead of requesting a URL that is guaranteed to 401.
 */
/**
 * 파일이나 폴더(zip)를 이 브라우저가 있는 PC 로 받는 주소. 링크로 바로 받아야 큰 파일도
 * 메모리에 쌓이지 않아 토큰을 주소에 싣는다. 토큰이 없으면 null.
 */
export const fileDownloadUrl = (filePath: string): string | null => {
  const token = getStoredAuthToken();
  return token ? `/api/file-tree/download${query({ path: filePath, token })}` : null;
};

export const mediaStreamUrl = (filePath: string): string | null => {
  const token = getStoredAuthToken();
  if (!token) {
    return null;
  }
  return `/api/file-tree/media/content${query({ path: filePath, token })}`;
};

const mediaContentPath = (filePath: string) =>
  `/api/file-tree/media/content${query({ path: filePath })}`;

const pluginAssetPath = (pluginName: string, assetFile: string) =>
  `/api/plugins/${encodeURIComponent(pluginName)}/assets/${encodeURIComponent(assetFile)}`;

// ─── API endpoints ──────────────────────────────────────────────────────────
// Every `/api/...` path the frontend talks to is declared here; components
// import a named method instead of assembling URLs of their own.

export const api = {
  // Auth endpoints (no token required)
  auth: {
    status: () => fetch('/api/auth/status'),
    login: (username: string, password: string) => fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    register: (username: string, password: string) => fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    refresh: () => post('/api/auth/refresh'),
    user: () => get('/api/auth/user'),
  },

  // Protected endpoints
  // config endpoint removed - no longer needed (frontend uses window.location)
  // After the projectName → projectId migration the path/query identifier is
  // the DB-assigned `projectId`; parameter names reflect that for clarity.
  projects: () => get('/api/projects'),
  archivedProjects: () => get('/api/projects/archived'),
  projectSessions: (
    projectId: string,
    { limit = 20, offset = 0 }: { limit?: number; offset?: number } = {},
    options: ApiRequestOptions = {},
  ) =>
    get(
      `/api/projects/${encodeURIComponent(projectId)}/sessions${query({ limit, offset })}`,
      options,
    ),
  projectTaskmaster: (projectId: string) =>
    get(`/api/projects/${encodeURIComponent(projectId)}/taskmaster`),
  renameProject: (projectId: string, displayName: string) =>
    put(`/api/projects/${projectId}/rename`, { displayName }),
  // Repoints an existing project at a different folder. The folder itself is not moved.
  updateProjectPath: (projectId: string, projectPath: string) =>
    put(`/api/projects/${encodeURIComponent(projectId)}/path`, { path: projectPath }),
  restoreProject: (projectId: string) =>
    post(`/api/projects/${encodeURIComponent(projectId)}/restore`),
  // `hardDelete` => server `?force=true` (remove DB row + Claude *.jsonl + sessions rows for path).
  deleteProject: (projectId: string, hardDelete = false) =>
    del(`/api/projects/${projectId}${query({ force: hardDelete })}`),
  createProject: (projectData: unknown) => post('/api/projects/create-project', projectData),
  // Reports what is already in the clone target folder so the wizard can ask
  // before git touches a folder that already holds source.
  cloneProjectPreflight: (projectPath: string, githubUrl: string) =>
    get(`/api/projects/clone-preflight${query({ path: projectPath, githubUrl })}`),
  migrateLegacyProjectStars: (projectIds: string[]) =>
    post('/api/projects/migrate-legacy-stars', { projectIds }),
  toggleProjectStar: (projectId: string) =>
    post(`/api/projects/${encodeURIComponent(projectId)}/toggle-star`),
  // EventSource cannot send an Authorization header, so the token rides along as
  // a query parameter on the streaming endpoints below.
  cloneProjectProgressUrl: (params: Record<string, QueryValue>) =>
    `/api/projects/clone-progress${query({ ...params, token: getStoredAuthToken() })}`,
  searchConversationsUrl: (searchQuery: string, limit = 50) =>
    `/api/providers/search/sessions${query({
      q: searchQuery,
      limit,
      token: getStoredAuthToken(),
    })}`,

  // Session endpoints. Provider/project metadata are resolved by the backend
  // from the session id.
  // Session deletion mirrors project deletion:
  // - default: archive only (`isArchived = 1`)
  // - hardDelete: remove the row and, by default, its persisted transcript file
  deleteSession: (sessionId: string, hardDelete = false) =>
    del(`/api/providers/sessions/${sessionId}${query({ force: hardDelete })}`),
  getArchivedSessions: () => get('/api/providers/sessions/archived'),
  // Resolves one session (by app id or provider-native id) to its metadata and
  // owning project — used when a /session/<id> URL isn't in loaded payloads.
  sessionDetails: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}`),
  runningSessions: () => get('/api/providers/sessions/running'),
  // 사이드바 고정 목록(`data.sessions`). 고정·해제는 결과만 돌려주므로 그 뒤에 목록을 다시 읽는다.
  pinnedSessions: (options: ApiRequestOptions = {}) => get('/api/providers/sessions/pinned', options),
  setSessionPinned: (sessionId: string, isPinned: boolean, options: ApiRequestOptions = {}) =>
    put(`/api/providers/sessions/${encodeURIComponent(sessionId)}/pin`, { isPinned }, options),
  // `excludeFolders` 아래 프로젝트의 세션은 빼고 센다 — 조용한 폴더(설정 > 모양).
  recentConversations: ({
    limit = 40,
    offset = 0,
    excludeFolders = [],
  }: { limit?: number; offset?: number; excludeFolders?: readonly string[] } = {}) =>
    get(`/api/providers/sessions/recent${query({ limit, offset, exclude: excludeFolders })}`),
  providerSessionId: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/provider-id`),
  restoreSession: (sessionId: string) => post(`/api/providers/sessions/${sessionId}/restore`),
  // Creates an independent session holding this one's conversation up to
  // `upToAnchorId` (all of it when omitted). The source is left untouched.
  forkSession: (sessionId: string, body: { upToAnchorId?: string; title?: string } = {}) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/fork`, body),
  // Moves a session into another project. It keeps its id; the conversation
  // continues from a copy made in the target project's directory.
  moveSession: (sessionId: string, projectId: string) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/move`, { projectId }),
  renameSession: (sessionId: string, summary: string) =>
    put(`/api/providers/sessions/${sessionId}`, { summary }),
  // 세션 설정 — 자동 대화 줄이기 기준(N턴마다 / 토큰 X 이상). 0 이면 그 기준은 꺼짐.
  sessionSettings: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/settings`),
  updateSessionSettings: (sessionId: string, body: { autoCompactEveryTurns?: number; autoCompactTokens?: number }) =>
    patch(`/api/providers/sessions/${encodeURIComponent(sessionId)}/settings`, body),

  // Scheduled messages: send a message to a session at a future time.
  scheduledMessages: {
    list: (sessionId?: string) =>
      get(`/api/scheduled-messages${sessionId ? query({ sessionId }) : ''}`),
    /** `fromSessionId` 가 있고 `sessionId` 와 다르면 다른 대화로 보내는 신호로 건다. */
    create: (body: { sessionId: string; content: string; scheduledFor: string; options?: unknown; fromSessionId?: string }) =>
      post('/api/scheduled-messages', body),
    /** 신호를 받을 수 있는 대화. 룸 참가자는 빠진다. */
    targets: () => get('/api/scheduled-messages/targets'),
    // 잘못 보낸 글을 첨부째 다른 대화(룸 포함)로 옮긴다.
    forward: (body: { sessionId: string; content: string; attachments: unknown[]; permissionMode?: string }) =>
      post('/api/scheduled-messages/forward', body),
    cancel: (id: string) => del(`/api/scheduled-messages/${encodeURIComponent(id)}`),
  },

  // Workspace file tree
  readFile: (projectId: string, filePath: string) =>
    get(`/api/file-tree/projects/${projectId}/file${query({ filePath })}`),
  // Raw bytes for a workspace file. The endpoint requires the auth header, so
  // media call sites fetch a blob through here instead of using a bare `src`.
  readFileBlob: (projectId: string, filePath: string, options: ApiRequestOptions = {}) =>
    get(fileContentPath(projectId, filePath), options),
  // Size and last-modified for a playable file, read from the response headers.
  // HEAD so the server answers from its stat alone and never reads the bytes.
  mediaMetadata: (filePath: string, options: ApiRequestOptions = {}) =>
    authenticatedFetch(mediaContentPath(filePath), { ...options, method: 'HEAD' }),
  // The playable files inside one configured media folder, newest first.
  listMediaFolder: (folderPath: string, options: ApiRequestOptions = {}) =>
    get(`/api/file-tree/media/list${query({ path: folderPath })}`, options),
  deleteMediaFile: (filePath: string) => del('/api/file-tree/media/file', { path: filePath }),
  // Removes a folder inside a library with everything in it. The server refuses
  // a folder that holds anything but playable media.
  deleteMediaFolder: (folderPath: string) => del('/api/file-tree/media/folder', { path: folderPath }),
  // Moving and renaming are one call: either field may be left out, and leaving
  // out both is the one combination the server refuses.
  moveMediaFile: (
    filePath: string,
    { targetFolder, name }: { targetFolder?: string | null; name?: string | null } = {},
  ) => post('/api/file-tree/media/move', { path: filePath, targetFolder, name }),
  // Writes the same track in another format, where the caller asked for it —
  // the folder a file was generated into is often not one anybody browses to.
  // The response waits for the conversion to finish, seconds for one file.
  transcodeMediaFile: (
    filePath: string,
    format: string,
    { targetFolder, name }: { targetFolder?: string | null; name?: string | null } = {},
  ) => post('/api/file-tree/media/transcode', { path: filePath, format, targetFolder, name }),
  // Whether a converter is installed, so the panel offers only what works.
  mediaCapabilities: (options: ApiRequestOptions = {}) =>
    get('/api/file-tree/media/capabilities', options),
  // 서버 컴퓨터의 파일 관리자(Finder 등)에서 파일 위치를 연다.
  revealInFileManager: (filePath: string) => post('/api/file-tree/reveal', { path: filePath }),
  saveFile: (projectId: string, filePath: string, content: string) =>
    put(`/api/file-tree/projects/${projectId}/file`, { filePath, content }),
  getFiles: (projectId: string, options: ApiRequestOptions = {}) =>
    get(`/api/file-tree/projects/${projectId}/files${query({ respectGitignore: true })}`, options),

  // File operations
  createFile: (
    projectId: string,
    { path, type, name }: { path: string; type: string; name: string },
  ) => post(`/api/file-tree/projects/${projectId}/files/create`, { path, type, name }),

  renameFile: (projectId: string, { oldPath, newName }: { oldPath: string; newName: string }) =>
    put(`/api/file-tree/projects/${projectId}/files/rename`, { oldPath, newName }),

  deleteFile: (projectId: string, { path, type }: { path: string; type: string }) =>
    del(`/api/file-tree/projects/${projectId}/files`, { path, type }),

  // Uploads with a progress bar go through XMLHttpRequest, which needs the URL.
  uploadFilesUrl: (projectId: string) =>
    `/api/file-tree/projects/${encodeURIComponent(projectId)}/files/upload`,

  // Browse filesystem for project suggestions
  browseFilesystem: (dirPath: string | null = null) =>
    get(`/api/file-tree/browse-filesystem${query({ path: dirPath })}`),

  createFolder: (folderPath: string) => post('/api/file-tree/create-folder', { path: folderPath }),

  // Git endpoints. The `project` param carries the DB projectId post-migration.
  git: {
    status: (projectId: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/status${query({ project: projectId })}`, options),
    diff: (projectId: string, filePath: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/diff${query({ project: projectId, file: filePath })}`, options),
    commitDiff: (projectId: string, commit: string) =>
      get(`/api/git/commit-diff${query({ project: projectId, commit })}`),
    fileWithDiff: (projectId: string, filePath: string) =>
      get(`/api/git/file-with-diff${query({ project: projectId, file: filePath })}`),
    branches: (projectId: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/branches${query({ project: projectId })}`, options),
    remoteStatus: (projectId: string) =>
      get(`/api/git/remote-status${query({ project: projectId })}`),
    commits: (
      projectId: string,
      { limit }: { limit?: number } = {},
      options: ApiRequestOptions = {},
    ) => get(`/api/git/commits${query({ project: projectId, limit })}`, options),
    checkout: (projectId: string, branch: string) =>
      post('/api/git/checkout', { project: projectId, branch }),
    createBranch: (projectId: string, branch: string) =>
      post('/api/git/create-branch', { project: projectId, branch }),
    deleteBranch: (projectId: string, branch: string, force = false) =>
      post('/api/git/delete-branch', { project: projectId, branch, force }),
    fetch: (projectId: string) => post('/api/git/fetch', { project: projectId }),
    pull: (projectId: string) => post('/api/git/pull', { project: projectId }),
    push: (projectId: string) => post('/api/git/push', { project: projectId }),
    publish: (projectId: string, branch: string) =>
      post('/api/git/publish', { project: projectId, branch }),
    discard: (projectId: string, file: string) =>
      post('/api/git/discard', { project: projectId, file }),
    deleteUntracked: (projectId: string, file: string) =>
      post('/api/git/delete-untracked', { project: projectId, file }),
    stage: (projectId: string, files: string[]) =>
      post('/api/git/stage', { project: projectId, files }),
    unstage: (projectId: string, files: string[]) =>
      post('/api/git/unstage', { project: projectId, files }),
    commit: (projectId: string, message: string, files: string[]) =>
      post('/api/git/commit', { project: projectId, message, files }),
    initialCommit: (projectId: string) => post('/api/git/initial-commit', { project: projectId }),
    init: (projectId: string) => post('/api/git/init', { project: projectId }),
    revertLocalCommit: (projectId: string) =>
      post('/api/git/revert-local-commit', { project: projectId }),
    generateCommitMessage: (projectId: string, files: string[], provider: string) =>
      post('/api/git/generate-commit-message', { project: projectId, files, provider }),
  },

  worktrees: {
    list: (projectId: string) => get(`/api/worktrees${query({ project: projectId })}`),
    create: (
      projectId: string,
      { branch, baseBranch }: { branch: string; baseBranch: string | null },
    ) => post('/api/worktrees/create', { project: projectId, branch, baseBranch }),
    open: (projectId: string, worktreePath: string) =>
      post('/api/worktrees/open', { project: projectId, worktreePath }),
    merge: (
      projectId: string,
      worktreePath: string,
      options: { squash?: boolean; message?: string; removeAfterMerge?: boolean },
    ) => post('/api/worktrees/merge', { project: projectId, worktreePath, ...options }),
    remove: (
      projectId: string,
      worktreePath: string,
      options: { force?: boolean; deleteBranch?: boolean },
    ) => post('/api/worktrees/remove', { project: projectId, worktreePath, ...options }),
  },

  // Team rooms: several AI participant sessions sharing one timeline. Every
  // response is the `{ success, data }` envelope — unwrap with readApiJson.
  rooms: {
    list: () => get('/api/rooms'),
    // Resolves to null data when the session is not a room host.
    bySession: (sessionId: string) =>
      get(`/api/rooms/by-session/${encodeURIComponent(sessionId)}`),
    get: (roomId: string) => get(`/api/rooms/${encodeURIComponent(roomId)}`),
    // Messages before `beforeId`, oldest first. The room detail only carries the latest ones.
    olderMessages: (roomId: string, beforeId: number, limit = 60) =>
      get(`/api/rooms/${encodeURIComponent(roomId)}/messages?before=${beforeId}&limit=${limit}`),
    create: (input: CreateRoomInput) => post('/api/rooms', input),
    addParticipant: (roomId: string, participant: RoomParticipantInput) =>
      post(`/api/rooms/${encodeURIComponent(roomId)}/participants`, participant),
    update: (roomId: string, changes: {
      permissionMode?: RoomPermissionMode;
      maxAutoTurns?: number;
      splitWork?: boolean;
      discussion?: boolean;
      hostLed?: boolean;
      autoCompact?: boolean;
      autoCompactEveryTurns?: number;
      autoCompactTokens?: number;
      notifyTelegram?: boolean;
    }) =>
      patch(`/api/rooms/${encodeURIComponent(roomId)}`, changes),
    // `hostCommand` runs the text as written in the host session instead of starting a round.
    postMessage: (roomId: string, message: { content: string; attachments?: unknown[]; hostCommand?: boolean }) =>
      post(`/api/rooms/${encodeURIComponent(roomId)}/messages`, message),
    // `displayName` 등 역할에 해당하는 칸을 고치면 그 참가자가 다음 차례에 바뀐
    // 역할 안내를 다시 받는다.
    updateParticipant: (
      roomId: string,
      participantId: string,
      changes: {
        permissionMode?: RoomPermissionMode;
        displayName?: string;
        roleName?: string;
        rolePrompt?: string;
        persona?: string;
        model?: string;
        effort?: string;
      },
    ) =>
      patch(`/api/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(participantId)}`, changes),
    /** 방장을 이 참가자에게 넘긴다. 명단에서 기다리던 멤버면 바로 상주로 들어온다. */
    setLeader: (roomId: string, participantId: string) =>
      post(`/api/rooms/${encodeURIComponent(roomId)}/leader`, { participantId }),
    removeParticipant: (roomId: string, participantId: string) =>
      del(`/api/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(participantId)}`),
    /** Shrinks one participant's context, or every participant's when no id is given. */
    compact: (roomId: string, participantId?: string) =>
      post(`/api/rooms/${encodeURIComponent(roomId)}/compact`, participantId ? { participantId } : {}),
    interrupt: (roomId: string) => post(`/api/rooms/${encodeURIComponent(roomId)}/interrupt`),
    // Takes back a message no participant has received yet.
    cancelPendingMessage: (roomId: string, messageId: number) =>
      del(`/api/rooms/${encodeURIComponent(roomId)}/messages/${messageId}`),
    stop: (roomId: string) => post(`/api/rooms/${encodeURIComponent(roomId)}/stop`),
  },

  // Provider (coding agent) endpoints — models, capabilities, sessions, MCP, skills.
  providers: {
    capabilities: () => get('/api/providers/capabilities'),
    authStatus: (provider: string) =>
      get(`/api/providers/${encodeURIComponent(provider)}/auth/status`),

    models: (provider: string) => get(`/api/providers/${provider}/models`),
    createModel: (provider: string, input: unknown) =>
      post(`/api/providers/${provider}/models`, input),
    updateModel: (provider: string, recordId: string | number, input: unknown) =>
      patch(`/api/providers/${provider}/models/${recordId}`, input),
    deleteModel: (provider: string, recordId: string | number) =>
      del(`/api/providers/${provider}/models/${recordId}`),

    createSession: (payload: {
      provider: string;
      projectPath: string;
      initialMessage?: unknown;
    }) => post('/api/providers/sessions', payload),
    sessionMessages: (
      sessionId: string,
      pagination: { limit?: number | null; offset?: number } = {},
      options: ApiRequestOptions = {},
    ) => get(sessionMessagesUrl(sessionId, pagination), options),
    sessionTokenUsage: (sessionId: string) =>
      get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/token-usage`),
    rateLimits: (provider: string) => get(`/api/providers/${provider}/rate-limits`),

    claudeAccounts: () => get('/api/providers/claude/accounts'),
    addClaudeAccount: (input: { label: string; configDir: string | null }) =>
      post('/api/providers/claude/accounts', input),
    updateClaudeAccount: (id: string, input: { label?: string; configDir?: string | null }) =>
      patch(`/api/providers/claude/accounts/${encodeURIComponent(id)}`, input),
    removeClaudeAccount: (id: string) =>
      del(`/api/providers/claude/accounts/${encodeURIComponent(id)}`),
    claudeLocalModels: (input: { server: LocalServerKind; baseUrl: string; apiKey: string }) =>
      post('/api/providers/claude/local-endpoint/models', input),
    connectClaudeLocalModel: (input: {
      server: LocalServerKind;
      baseUrl: string;
      apiKey: string;
      model: string;
      contextWindow: number | null;
    }) =>
      post('/api/providers/claude/local-endpoint/accounts', input),
    localModelInstructions: () => get('/api/providers/claude/local-endpoint/instructions'),
    saveLocalModelInstructions: (input: { scope: string; text: string; previous: string }) =>
      put('/api/providers/claude/local-endpoint/instructions', input),
    claudeAccountUsage: (id: string) =>
      get(`/api/providers/claude/accounts/${encodeURIComponent(id)}/usage`),

    sessionActiveModel: (provider: string, sessionId: string) =>
      get(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-model`),
    setSessionActiveModel: (provider: string, sessionId: string, model: string) =>
      post(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-model`, {
        model,
      }),
    setSessionActiveEffort: (provider: string, sessionId: string, effort: string) =>
      post(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-effort`, {
        effort,
      }),

    mcpServers: (
      provider: string,
      { scope, workspacePath }: { scope: string; workspacePath?: string },
    ) => get(`/api/providers/${provider}/mcp/servers${query({ scope, workspacePath })}`),
    saveMcpServer: (provider: string, payload: unknown) =>
      post(`/api/providers/${provider}/mcp/servers`, payload),
    deleteMcpServer: (
      provider: string,
      serverName: string,
      { scope, workspacePath }: { scope: string; workspacePath?: string },
    ) =>
      del(
        `/api/providers/${provider}/mcp/servers/${encodeURIComponent(serverName)}${query({ scope, workspacePath })}`,
      ),
    saveGlobalMcpServer: (payload: unknown) => post('/api/providers/mcp/servers/global', payload),
    managedMcpServers: () => get('/api/providers/mcp/managed'),
    runManagedMcpAction: (id: string, action: 'update' | 'restart') =>
      post(`/api/providers/mcp/managed/${action}`, { id }),
    testMcpServer: (provider: string, payload: unknown) =>
      post(`/api/providers/${provider}/mcp/test`, payload),

    skills: (provider: string, { workspacePath }: { workspacePath?: string } = {}) =>
      get(`/api/providers/${encodeURIComponent(provider)}/skills${query({ workspacePath })}`),
    saveSkills: (provider: string, payload: unknown) =>
      post(`/api/providers/${provider}/skills`, payload),
  },

  // 설정 → 스킬: 내가 만든 스킬과 CLI 에 딸려 온 스킬을 함께 관리한다.
  skillLibrary: {
    list: () => get('/api/providers/skills/library'),
    create: (payload: unknown) => post('/api/providers/skills/library', payload),
    read: (id: string) => get(`/api/providers/skills/library/item${query({ id })}`),
    update: (payload: unknown) => put('/api/providers/skills/library/item', payload),
    remove: (id: string) => del(`/api/providers/skills/library/item${query({ id })}`),
    setEverywhere: (payload: unknown) => put('/api/providers/skills/library/everywhere', payload),
    /** 채팅 메뉴용: 이 폴더에서 CLI 가 실제로 쓸 수 있는 스킬. */
    usable: (provider: string, workspacePath: string) =>
      get(`/api/providers/${encodeURIComponent(provider)}/skills/usable${query({ workspacePath })}`),
  },

  // Slash commands
  commands: {
    // `projectPath` stays optional: a workspace without a resolved path omits
    // the field entirely, which is what the server expects.
    list: (projectPath: string | undefined) => post('/api/commands/list', { projectPath }),
    execute: (payload: unknown) => post('/api/commands/execute', payload),
  },

  // Chat attachments, stored globally under ~/.cloudcli/assets
  assets: {
    uploadFiles: (formData: FormData) =>
      authenticatedFetch('/api/assets/files', {
        method: 'POST',
        headers: {}, // Let browser set Content-Type for FormData
        body: formData,
      }),
    file: (storedName: string) => get(`/api/assets/files/${encodeURIComponent(storedName)}`),
    image: (filename: string, options: ApiRequestOptions = {}) =>
      get(`/api/assets/images/${encodeURIComponent(filename)}`, options),
    // An image a provider generated during a turn (Codex's image_gen), addressed
    // by the absolute path the transcript carries. The server serves only files
    // inside the provider's generated-images folder.
    generatedImage: (imagePath: string, options: ApiRequestOptions = {}) =>
      get(`/api/assets/generated-images${query({ path: imagePath })}`, options),
  },

  // TaskMaster endpoints — all addressed by DB projectId post-migration.
  taskmaster: {
    // Update a task
    updateTask: (projectId: string, taskId: string | number, updates: unknown) =>
      put(`/api/taskmaster/update-task/${projectId}/${taskId}`, updates),

    tasks: (projectId: string) => get(`/api/taskmaster/tasks/${encodeURIComponent(projectId)}`),
    mcpStatus: () => get('/api/taskmaster/mcp-status'),
    installationStatus: () => get('/api/taskmaster/installation-status'),

    prdFiles: (projectId: string) => get(`/api/taskmaster/prd/${encodeURIComponent(projectId)}`),
    prdFile: (projectId: string, fileName: string) =>
      get(`/api/taskmaster/prd/${encodeURIComponent(projectId)}/${encodeURIComponent(fileName)}`),
    savePrd: (projectId: string, { fileName, content }: { fileName: string; content: string }) =>
      post(`/api/taskmaster/prd/${encodeURIComponent(projectId)}`, { fileName, content }),
  },

  // User endpoints
  user: {
    gitConfig: () => get('/api/user/git-config'),
    updateGitConfig: (gitName: string, gitEmail: string) =>
      post('/api/user/git-config', { gitName, gitEmail }),
    onboardingStatus: () => get('/api/user/onboarding-status'),
    completeOnboarding: () => post('/api/user/complete-onboarding'),

    // Preferences and chat drafts live server-side so they follow the user
    // from one device to another. `savePreferences` is a merge-patch: only the
    // keys it is given are written.
    preferences: () => get('/api/user/preferences'),
    savePreferences: (updates: Record<string, unknown>) =>
      patch('/api/user/preferences', updates),
    drafts: () => get('/api/user/drafts'),
    saveDraft: (scope: string, draft: { text: string; queuedMessage?: unknown }) =>
      put('/api/user/drafts', { scope, ...draft }),
    deleteDraft: (scope: string) => del('/api/user/drafts', { scope }),
  },

  // Server-side settings: API keys, stored credentials, notifications, web push
  settings: {
    apiKeys: () => get('/api/settings/api-keys'),
    createApiKey: (keyName: string) => post('/api/settings/api-keys', { keyName }),
    deleteApiKey: (keyId: string) => del(`/api/settings/api-keys/${keyId}`),
    toggleApiKey: (keyId: string, isActive: boolean) =>
      patch(`/api/settings/api-keys/${keyId}/toggle`, { isActive }),

    credentials: (type: string) => get(`/api/settings/credentials${query({ type })}`),
    createCredential: (payload: {
      credentialName: string;
      credentialType: string;
      credentialValue: string;
      description?: string;
    }) => post('/api/settings/credentials', payload),
    deleteCredential: (credentialId: string) => del(`/api/settings/credentials/${credentialId}`),
    toggleCredential: (credentialId: string, isActive: boolean) =>
      patch(`/api/settings/credentials/${credentialId}/toggle`, { isActive }),

    notificationPreferences: () => get('/api/settings/notification-preferences'),
    saveNotificationPreferences: (preferences: unknown) =>
      put('/api/settings/notification-preferences', preferences),

    push: {
      vapidPublicKey: () => get('/api/settings/push/vapid-public-key'),
      subscribe: (subscription: { endpoint?: string; keys?: unknown }) =>
        post('/api/settings/push/subscribe', subscription),
      unsubscribe: (endpoint: string) => post('/api/settings/push/unsubscribe', { endpoint }),
    },
  },

  // 텔레그램 브리지. 봇 토큰과 허용 chat id 는 `.env` 가 아니라 서버 설정에 있어서
  // 설정 화면이 여기로 읽고 쓴다. `settings` 가 돌려주는 토큰은 항상 마스킹된 값이고,
  // 평문 토큰이 실릴 수 있는 것은 방금 입력한 값을 확인하는 `test` 뿐이다.
  telegram: {
    settings: () => get('/api/telegram/settings'),
    saveSettings: (settings: TelegramSettingsUpdate) => put('/api/telegram/settings', settings),
    test: (botToken?: string) => post('/api/telegram/test', botToken ? { botToken } : {}),
    // 토큰을 확인하고, 맞으면 바로 저장한다.
    saveToken: (botToken: string) => post('/api/telegram/token', { botToken }),
    // "텔레그램에서 열기" 링크를 만들고, 시작을 눌렀는지 본다.
    startPairing: () => post('/api/telegram/pairing', {}),
    pairingStatus: () => get('/api/telegram/pairing'),
    cancelPairing: () => del('/api/telegram/pairing'),
    // 저장된 토큰으로 봇이 받아 둔 메시지를 읽어 chat id 후보를 뽑는다.
    // 토큰은 보내지 않는다 — 서버가 저장된 것을 쓴다.
    discoverChats: () => get('/api/telegram/discover-chats'),
    // 세션 하나의 "이 작업 알림 받기". 켜 둔 동안에는 웹에서 시작한 작업도
    // 끝나면 텔레그램으로 간다. 텔레그램에서 시작한 작업의 회신은 이 값과
    // 무관하게 항상 온다.
    sessionNotifications: (sessionId: string) =>
      get(`/api/telegram/session-notifications?sessionId=${encodeURIComponent(sessionId)}`),
    saveSessionNotifications: (sessionId: string, enabled: boolean) =>
      put('/api/telegram/session-notifications', { sessionId, enabled }),
  },

  // 세션 공유 링크. 링크를 받은 사람은 로그인 없이 그 세션만 읽고 질문한다.
  // 게스트 쪽 호출은 로그인 토큰을 싣지 않아야 해서 여기가 아니라
  // `modules/session-share/guestApi.ts` 에 있다.
  sessionShares: {
    list: (sessionId: string) => get(`/api/session-shares?sessionId=${encodeURIComponent(sessionId)}`),
    create: (body: {
      sessionId: string;
      permissionMode: string;
      expiresInHours: number | null;
      allowQuestions?: boolean;
      answersOnly?: boolean;
    }) => post('/api/session-shares', body),
    revoke: (id: number) => del(`/api/session-shares/${id}`),
    // 바깥 공유용 터널(cloudflared quick tunnel). 서버에 하나만 뜬다.
    startTunnel: () => post('/api/session-shares/tunnel', {}),
    stopTunnel: () => del('/api/session-shares/tunnel'),
    // 세션 권한이 바뀌면 열린 링크도 따라가게 한다. 링크가 없으면 아무 일도 없다.
    syncPermission: (sessionId: string, permissionMode: string) =>
      put('/api/session-shares/permission', { sessionId, permissionMode }),
  },

  // 프로젝트·대화·그룹 잠금. 비밀번호는 잠금마다 다르다. 응답은 모두 바뀐 뒤의 잠금 현황이다.
  projectLocks: {
    get: () => get('/api/project-locks'),
    lock: (key: string, password: string) => post('/api/project-locks/lock', { key, password }),
    setPassword: (key: string, currentPassword: string, newPassword: string) =>
      put('/api/project-locks/password', { key, currentPassword, newPassword }),
    unlock: (key: string, password: string) => post('/api/project-locks/unlock', { key, password }),
    relock: (key: string) => post('/api/project-locks/relock', { key }),
  },

  plugins: {
    list: () => get('/api/plugins'),
    // 등록된 프로젝트 폴더에서 찾은, 아직 연결하지 않은 플러그인.
    linkable: () => get('/api/plugins/linkable'),
    install: (url: string) => post('/api/plugins/install', { url }),
    uninstall: (name: string) => del(`/api/plugins/${encodeURIComponent(name)}`),
    update: (name: string) => post(`/api/plugins/${encodeURIComponent(name)}/update`),
    toggle: (name: string, enabled: boolean) =>
      put(`/api/plugins/${encodeURIComponent(name)}/enable`, { enabled }),
    // Plugin bundles/icons are fetched with auth headers and handed to the
    // browser as blobs, so a bare asset URL is never requested unauthenticated.
    asset: (pluginName: string, assetFile: string) => get(pluginAssetPath(pluginName, assetFile)),
    // Exposed so the icon cache can key on the resolved asset path.
    assetUrl: pluginAssetPath,
    rpc: (pluginName: string, method: string, path: string, body?: unknown) =>
      authenticatedFetch(
        `/api/plugins/${encodeURIComponent(pluginName)}/rpc/${String(path).replace(/^\//, '')}`,
        {
          method: method || 'GET',
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
      ),
  },

  browserUse: {
    status: () => get('/api/browser-use/status'),
    settings: () => get('/api/browser-use/settings'),
    saveSettings: (settings: unknown) => put('/api/browser-use/settings', settings),
    sessions: () => get('/api/browser-use/sessions'),
    stopSession: (sessionId: string) => post(`/api/browser-use/sessions/${sessionId}/stop`),
    deleteSession: (sessionId: string) => del(`/api/browser-use/sessions/${sessionId}`),
    installRuntime: () => post('/api/browser-use/runtime/install'),
  },

  voice: {
    health: () => get('/api/voice/health'),
    transcribe: (formData: FormData, headers: Record<string, string> = {}) =>
      authenticatedFetch('/api/voice/transcribe', {
        method: 'POST',
        headers,
        body: formData,
      }),
    tts: (text: string, options: ApiRequestOptions = {}) => post('/api/voice/tts', { text }, options),
  },

  // 설정 → 외부 연결. ai-cli 전체를 cloudflared 임시 터널로 바깥에 연다.
  remoteAccess: {
    state: () => get('/api/remote-access'),
    start: () => post('/api/remote-access/start', {}),
    stop: () => post('/api/remote-access/stop', {}),
    updateSettings: (settings: { notifyTelegram: boolean }) => put('/api/remote-access/settings', settings),
    testNotify: () => post('/api/remote-access/test-notify', {}),
  },

  system: {
    update: () => post('/api/system/update'),
    // 설치된 버전과 저장소(origin/main) 버전, 그 사이의 커밋. refresh 면 저장소를 다시 받아 본다.
    updateStatus: (refresh = false) => get(`/api/system/update-status${refresh ? '?refresh=1' : ''}`),
    // 설치는 시작만 하고 돌아온다. 진행은 `/health` 의 agentSdkUpdates 로 본다.
    updateAgentSdk: (names: string[]) => post('/api/system/agent-sdk/update', { names }),
    restart: () => post('/api/system/restart'),
    skipAgentSdk: (names: string[]) => post('/api/system/agent-sdk/skip', { names }),
  },
};

// ---------------------------

//----------------- VOICE TRANSCRIPTION AND SPEECH ------------

/**
 * Builds a URL against the user's own OpenAI-compatible voice endpoint. Private to the
 * voice helpers below, which bypass the CloudCLI proxy when a base URL is configured.
 */
function voiceDirectUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, '')}${path}`;
}

/**
 * Serializes the active voice configuration so callers can detect a settings change and
 * drop cached synthesized audio.
 */
export function voiceConfigSignature(): string {
  return JSON.stringify(readVoiceConfig());
}

/**
 * Transcribes recorded audio, posting directly to the user's configured OpenAI-compatible
 * endpoint when one is set and otherwise going through the CloudCLI voice proxy.
 */
export function transcribeVoice(blob: Blob, filename: string): Promise<Response> {
  const config = readVoiceConfig();
  const body = new FormData();

  if (config.baseUrl.trim()) {
    body.append('file', blob, filename);
    body.append('model', config.sttModel || 'whisper-1');
    return fetch(voiceDirectUrl(config.baseUrl.trim(), '/audio/transcriptions'), {
      method: 'POST',
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      body,
    });
  }

  body.append('audio', blob, filename);
  return api.voice.transcribe(body, voiceConfigHeaders());
}

/**
 * Synthesizes speech for the given text, using the user's configured OpenAI-compatible
 * endpoint when one is set and otherwise the CloudCLI voice proxy.
 */
export function synthesizeVoice(text: string, signal: AbortSignal): Promise<Response> {
  const config = readVoiceConfig();

  if (config.baseUrl.trim()) {
    return fetch(voiceDirectUrl(config.baseUrl.trim(), '/audio/speech'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.ttsModel || 'tts-1',
        voice: config.ttsVoice || 'alloy',
        input: text,
        ...(config.ttsFormat.trim() ? { response_format: config.ttsFormat.trim() } : {}),
      }),
      signal,
    });
  }

  return api.voice.tts(text, { headers: voiceConfigHeaders(), signal });
}
