import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { messageSourcesDb, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { broadcastSessionUpserted, chatRunRegistry } from '@/modules/websocket/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { localModelField } from '@/modules/providers/services/claude-local-endpoint.service.js';
import { sessionHistoryCache } from '@/modules/providers/services/session-history-cache.service.js';
import type {
  FetchHistoryOptions,
  FetchHistoryResult,
  LLMProvider,
  NormalizedMessage,
  SessionForkAncestor,
  SessionLocalModel,
} from '@/shared/types.js';
import { AUTO_COMPACT_MAX_EVERY_TURNS, AUTO_COMPACT_MAX_TOKENS, parseAutoCompactSetting } from '@/shared/auto-compact.js';
import { AppError, sliceTailPage } from '@/shared/utils.js';

type CreateAppSessionResult = {
  sessionId: string;
  provider: LLMProvider;
  projectPath: string;
  sessionName: string;
};

type ArchivedSessionListItem = {
  sessionId: string;
  provider: LLMProvider;
  /** 로컬 모델과의 대화. provider 는 `claude` 라 화면이 이것으로 이름과 아이콘을 고른다. */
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

type RecentSessionListItem = Pick<
  ArchivedSessionListItem,
  'sessionId' | 'provider' | 'localModel' | 'projectId' | 'projectDisplayName' | 'sessionTitle' | 'lastActivity'
> & {
  /** 사이드바에 고정한 대화인지. */
  isPinned: boolean;
  /** 갈라 낸 원래 대화의 앱 id. 포크가 아니면 null. */
  forkedFromSessionId: string | null;
};

/**
 * 고정 목록 한 줄. 프로젝트 트리가 페이지 밖의 고정 대화도 제 부모 아래에 붙일 수
 * 있도록 조상까지 싣는다.
 */
type PinnedSessionListItem = RecentSessionListItem & {
  forkAncestors: SessionForkAncestor[];
};

type RecentSessionsPage = {
  conversations: RecentSessionListItem[];
  total: number;
  hasMore: boolean;
};

type SessionSettings = {
  autoCompactEveryTurns: number;
  autoCompactTokens: number;
  turnsSinceCompact: number;
};

type SessionDetails = {
  /** Canonical app-facing session id (may differ from the looked-up id when a provider-native id was given). */
  sessionId: string;
  provider: LLMProvider;
  /** 로컬 모델과의 대화. provider 는 `claude` 라 화면이 이것으로 이름과 아이콘을 고른다. */
  localModel?: SessionLocalModel;
  summary: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isArchived: boolean;
  project: {
    projectId: string;
    path: string;
    fullPath: string;
    displayName: string;
    isStarred: boolean;
    isArchived: boolean;
  } | null;
};

const MAX_CLOUDCLI_SESSION_NAME_WORDS = 4;

function buildCloudCliSessionName(initialMessage: string): string {
  const words = initialMessage.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, MAX_CLOUDCLI_SESSION_NAME_WORDS).join(' ') || 'Untitled Session';
}

/**
 * Removes one file if it exists.
 */
async function removeFileIfExists(filePath: string): Promise<boolean> {
  try {
    await fsp.unlink(filePath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

/**
 * Archive rows need a stable project label even when the owning project is not
 * part of the active sidebar payload. This lightweight resolver keeps the
 * archive API self-contained while still matching the project's stored display
 * name when one exists.
 */
function resolveProjectDisplayName(
  projectPath: string | null,
  customProjectName: string | null | undefined,
): string {
  const trimmedCustomName = typeof customProjectName === 'string' ? customProjectName.trim() : '';
  if (trimmedCustomName.length > 0) {
    return trimmedCustomName;
  }

  if (!projectPath) {
    return 'Unknown Project';
  }

  return path.basename(projectPath) || projectPath;
}

/**
 * Application service for provider-backed session message operations.
 *
 * Callers pass a provider id and this service resolves the concrete provider
 * class, keeping normalization/history call sites decoupled from implementation
 * file layout.
 */
export const sessionsService = {
  /**
   * Lists provider ids that can load session history and normalize live messages.
   */
  listProviderIds(): LLMProvider[] {
    return providerRegistry.listProviders().map((provider) => provider.id);
  },

  /**
   * Returns app-facing ids for provider runs that are currently processing.
   *
   * This is intentionally status-only: callers that only need sidebar activity
   * indicators should not attach to chat streams or request replayed messages.
   */
  listRunningSessions(): Array<{
    sessionId: string;
    provider: LLMProvider;
    startedAt: number;
    lastSeq: number;
  }> {
    return chatRunRegistry.listRunningRuns();
  },

  /**
   * Returns the active conversation feed in true global activity order.
   */
  listRecentSessions(limit: number, offset: number, excludedFolders: readonly string[] = []): RecentSessionsPage {
    const page = sessionsDb.getRecentSessionsPage(limit, offset, excludedFolders);
    const projectCache = new Map<string, ReturnType<typeof projectsDb.getProjectPath>>();
    const conversations = page.sessions.map((session) => {
      const projectPath = session.project_path?.trim() ? session.project_path : null;
      let project = null;

      if (projectPath) {
        if (!projectCache.has(projectPath)) {
          projectCache.set(projectPath, projectsDb.getProjectPath(projectPath));
        }
        project = projectCache.get(projectPath) ?? null;
      }

      return {
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        ...localModelField(session.claude_account_id),
        projectId: project?.project_id ?? null,
        projectDisplayName: resolveProjectDisplayName(projectPath, project?.custom_project_name),
        sessionTitle: session.custom_name?.trim() || session.session_id,
        lastActivity: session.updated_at ?? session.created_at ?? null,
        isPinned: Boolean(session.pinned_at),
        forkedFromSessionId: session.forked_from_session_id ?? null,
      };
    });

    return {
      conversations,
      total: page.total,
      hasMore: offset + conversations.length < page.total,
    };
  },

  /**
   * Resolves the provider-native session id a runtime needs for resume.
   *
   * Callers hand provider runtimes the stable app session id; the provider
   * CLIs/SDKs only understand their own native id, which lives on the session
   * row. Ids without a row are assumed to be provider-native already (direct
   * API callers that reference sessions the watcher has not indexed yet).
   */
  resolveProviderSessionId(sessionId: string | null | undefined): string | null {
    if (!sessionId) {
      return null;
    }

    const session = sessionsDb.getSessionById(sessionId);
    return session ? session.provider_session_id : sessionId;
  },

  /**
   * Normalizes one provider-native event into frontend session message events.
   */
  normalizeMessage(
    providerName: string,
    raw: unknown,
    sessionId: string | null,
  ): NormalizedMessage[] {
    return providerRegistry.resolveProvider(providerName).sessions.normalizeMessage(raw, sessionId);
  },

  /**
   * Allocates a stable app-facing session id before any provider run happens.
   *
   * This is the entry point of the session gateway: the frontend calls this
   * (via `POST /api/providers/sessions`) when the user starts a brand-new
   * chat, navigates to the returned id immediately, and the id never changes
   * for the lifetime of the conversation. The provider-native id is mapped to
   * this row later, when the provider runtime announces it mid-run. Its title
   * comes directly from the first visible CloudCLI message and is limited to
   * four whole words before any provider-owned storage exists.
   */
  createAppSession(
    provider: LLMProvider,
    projectPath: string,
    initialMessage: string,
  ): CreateAppSessionResult {
    const normalizedProjectPath = projectPath.trim();
    if (!normalizedProjectPath) {
      throw new AppError('projectPath is required.', {
        code: 'PROJECT_PATH_REQUIRED',
        statusCode: 400,
      });
    }

    const sessionId = randomUUID();
    const sessionName = buildCloudCliSessionName(initialMessage);
    sessionsDb.createAppSession(sessionId, provider, normalizedProjectPath, sessionName);

    return {
      sessionId,
      provider,
      projectPath: normalizedProjectPath,
      sessionName,
    };
  },

  /**
   * Branches a session into an independent one containing its conversation up
   * to `upToAnchorId` (the whole thing when omitted).
   *
   * The source is left completely untouched — this is the "try two approaches"
   * action, not a destructive one.
   */
  async forkSessionById(
    sessionId: string,
    options: { upToAnchorId?: string; title?: string } = {},
  ): Promise<CreateAppSessionResult> {
    const source = sessionsDb.getSessionById(sessionId);
    if (!source) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const provider = source.provider as LLMProvider;
    const fork = providerRegistry.resolveProvider(provider).fork;
    if (!fork) {
      throw new AppError(`Sessions cannot be forked for provider "${provider}".`, {
        code: 'FORK_NOT_SUPPORTED',
        statusCode: 409,
      });
    }

    // A session that has never run has no transcript to copy, so there is
    // nothing a fork of it could resume from.
    if (!source.provider_session_id || !source.jsonl_path) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'FORK_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    const sessionName = options.title?.trim()
      || `${source.custom_name?.trim() || 'Session'} (fork)`;

    const forked = await fork.forkSession({
      providerSessionId: source.provider_session_id,
      jsonlPath: source.jsonl_path,
      projectPath: source.project_path ?? '',
      upToAnchorId: options.upToAnchorId,
      title: sessionName,
    });

    const forkSessionId = randomUUID();
    sessionsDb.createForkedSession({
      sessionId: forkSessionId,
      provider,
      projectPath: source.project_path ?? '',
      customName: sessionName,
      providerSessionId: forked.providerSessionId,
      jsonlPath: forked.jsonlPath,
      forkedFromSessionId: sessionId,
      // A fork that silently dropped to the catalog default would answer
      // differently from the conversation it was branched from.
      model: source.model,
      effort: source.effort,
    });

    await broadcastSessionUpserted(forkSessionId);

    return {
      sessionId: forkSessionId,
      provider,
      projectPath: source.project_path ?? '',
      sessionName,
    };
  },

  /**
   * Moves a conversation into another project and keeps it going there.
   *
   * A conversation is tied to its working directory on the provider side —
   * Claude keeps transcripts in one folder per directory, and both indexers
   * file a transcript under the directory it records — so changing the row's
   * project alone would not survive the next sync, and Claude could not resume
   * it. Instead the conversation is forked into the target directory and this
   * session is pointed at the copy, the same way an edit rewinds a Codex
   * session.
   *
   * The session keeps its id, so open tabs, links and anything else that
   * names it keep working. The original transcript stays on disk untouched and
   * is recorded as superseded so the indexer does not offer it back.
   */
  async moveSessionToProject(
    sessionId: string,
    targetProjectId: string,
  ): Promise<{ sessionId: string; projectId: string; projectPath: string }> {
    const source = sessionsDb.getSessionById(sessionId);
    if (!source) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const target = projectsDb.getProjectById(targetProjectId);
    if (!target || target.isArchived) {
      throw new AppError('The target project was not found.', {
        code: 'PROJECT_NOT_FOUND',
        statusCode: 404,
      });
    }
    if (target.project_path === source.project_path) {
      throw new AppError('The session is already in that project.', {
        code: 'MOVE_SAME_PROJECT',
        statusCode: 400,
      });
    }

    const provider = source.provider as LLMProvider;
    const fork = providerRegistry.resolveProvider(provider).fork;
    if (!fork) {
      throw new AppError(`Sessions cannot be moved for provider "${provider}".`, {
        code: 'MOVE_NOT_SUPPORTED',
        statusCode: 409,
      });
    }

    // A session that has never run has nothing on the provider side to carry
    // over; there is no transcript to fork.
    if (!source.provider_session_id || !source.jsonl_path || !source.project_path) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'MOVE_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    // A running turn is still appending to the transcript being copied; the
    // copy would miss the end of it and the run would write to the old file.
    if (chatRunRegistry.isProcessing(sessionId)) {
      throw new AppError('Stop the running turn before moving this session.', {
        code: 'MOVE_SESSION_RUNNING',
        statusCode: 409,
      });
    }

    // 턴은 끝났어도 프로세스가 남아 있을 수 있다 — 백그라운드 작업(예: 띄워 둔
    // 개발 서버)을 기다리느라 런타임이 붙잡아 둔 경우다. 그 프로세스는 옛 폴더를
    // 작업 위치로 삼고 옛 기록에 쓴다. 그대로 두면 작업이 보고해 올 때 모델이
    // 옮긴 뒤에도 옛 프로젝트에서 대화를 이어 간다. 복사하기 전에 정리한다.
    // 붙잡힌 것이 없으면 아무 일도 하지 않는다.
    try {
      await providerRegistry.resolveProvider(provider).runtime.abort(sessionId);
    } catch (error) {
      console.warn('[Sessions] 이동 전에 남은 프로세스를 정리하지 못했습니다', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const moved = await fork.forkSession({
      providerSessionId: source.provider_session_id,
      jsonlPath: source.jsonl_path,
      projectPath: source.project_path,
      targetProjectPath: target.project_path,
      title: source.custom_name ?? undefined,
    });

    sessionsDb.markProviderSessionSuperseded({
      providerSessionId: source.provider_session_id,
      provider,
      sessionId,
      jsonlPath: source.jsonl_path,
    });
    sessionsDb.repointSessionToProviderSession(sessionId, {
      providerSessionId: moved.providerSessionId,
      jsonlPath: moved.jsonlPath,
      projectPath: target.project_path,
    });

    await broadcastSessionUpserted(sessionId);

    return {
      sessionId,
      projectId: target.project_id,
      projectPath: target.project_path,
    };
  },

  /**
   * 프로젝트 경로를 바꾼 뒤, 그 프로젝트의 대화가 새 폴더에서 이어지게 한다.
   *
   * 경로 변경은 DB 의 경로만 바꾼다. 그런데 대화 기록에는 옛 폴더가 적혀 있어
   * 다음 동기화 때 세션이 옛 경로로 되돌아가고, 없는 폴더에서 Claude 를
   * 띄우다 "native binary not found" 로 실패했다. 그래서 대화 옮기기와
   * 똑같이 기록을 새 폴더 쪽으로 복사하고, 옛 기록은 다시 잡지 않게 표시한다.
   *
   * 한 대화가 실패해도 나머지는 계속 옮긴다. 옮기지 못한 대화 수를 돌려준다.
   */
  async relocateProjectSessions(
    fromPath: string,
    toPath: string,
  ): Promise<{ relocated: number; failed: number }> {
    let relocated = 0;
    let failed = 0;
    if (!fromPath || !toPath || fromPath === toPath) {
      return { relocated, failed };
    }

    // 경로를 바꾸면 ON UPDATE CASCADE 로 세션이 이미 새 경로에 붙어 있다.
    // 동기화가 먼저 돌아 옛 경로로 되돌아간 세션도 함께 본다.
    const candidates = [
      ...sessionsDb.getSessionsByProjectPathIncludingArchived(toPath),
      ...sessionsDb.getSessionsByProjectPathIncludingArchived(fromPath),
    ];
    const seen = new Set<string>();

    for (const session of candidates) {
      if (seen.has(session.session_id)) continue;
      seen.add(session.session_id);
      if (!session.provider_session_id || !session.jsonl_path) continue;

      const provider = session.provider as LLMProvider;
      let resolved;
      try {
        resolved = providerRegistry.resolveProvider(provider);
      } catch {
        continue;
      }
      if (!resolved.fork) continue;

      try {
        // 옛 폴더를 작업 위치로 붙잡혀 있던 프로세스는 복사 전에 정리한다.
        try {
          await resolved.runtime.abort(session.session_id);
        } catch {
          // 붙잡힌 프로세스가 없거나 이미 끝났다. 복사는 그대로 한다.
        }
        const moved = await resolved.fork.forkSession({
          providerSessionId: session.provider_session_id,
          jsonlPath: session.jsonl_path,
          projectPath: fromPath,
          targetProjectPath: toPath,
          title: session.custom_name ?? undefined,
        });
        sessionsDb.markProviderSessionSuperseded({
          providerSessionId: session.provider_session_id,
          provider,
          sessionId: session.session_id,
          jsonlPath: session.jsonl_path,
        });
        sessionsDb.repointSessionToProviderSession(session.session_id, {
          providerSessionId: moved.providerSessionId,
          jsonlPath: moved.jsonlPath,
          projectPath: toPath,
        });
        await broadcastSessionUpserted(session.session_id);
        relocated += 1;
      } catch (error) {
        failed += 1;
        console.warn('[Sessions] 경로를 바꾼 프로젝트의 대화를 새 폴더로 옮기지 못했습니다', {
          sessionId: session.session_id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { relocated, failed };
  },

  /**
   * Resolves the provider-native id only for an explicit user copy action.
   * Normal session payloads continue to expose only the stable app id.
   */
  getProviderSessionId(sessionId: string): string {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (!session.provider_session_id) {
      throw new AppError('This session ID is not available yet.', {
        code: 'PROVIDER_SESSION_ID_NOT_AVAILABLE',
        statusCode: 409,
      });
    }

    return session.provider_session_id;
  },

  /**
   * Fetches persisted history by app session id.
   *
   * Provider and provider-specific lookup hints are resolved from the indexed
   * session metadata in the database. The provider adapter receives the
   * provider-native session id (the one written into transcripts on disk),
   * and every returned message is remapped back to the app session id so
   * provider ids never reach the frontend.
   */
  /**
   * Resolves where a conversation must resume from so that one already-sent
   * message, and everything after it, is replaced.
   *
   * Returns `null` when the provider cannot do this at all, which is how the
   * chat gateway knows to refuse the request rather than silently sending the
   * edit as a new message at the end of the conversation.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null } | null> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const sessions = providerRegistry.resolveProvider(session.provider as LLMProvider).sessions;
    if (!sessions.resolveEditAnchor) {
      return null;
    }

    return sessions.resolveEditAnchor(sessionId, anchorId);
  },

  /**
   * Whether editing a message on this session's provider means rewinding it on
   * disk first, rather than handing the anchor to the runtime as a resume
   * option.
   *
   * Answering this without doing anything is the point: the rewind moves the
   * session onto a different provider transcript and cannot be undone, so the
   * gateway has to know which shape the run takes before it commits to one.
   */
  providerRewindsForEdit(sessionId: string): boolean {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    return Boolean(providerRegistry.resolveProvider(session.provider as LLMProvider).sessions.rewindSession);
  },

  /**
   * Rewinds a session on disk so `keepThroughId` is the last row it holds.
   *
   * Only call this once the run is admitted — see `providerRewindsForEdit`.
   */
  async rewindSessionForEdit(sessionId: string, keepThroughId: string | null): Promise<void> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const sessions = providerRegistry.resolveProvider(session.provider as LLMProvider).sessions;
    await sessions.rewindSession?.(sessionId, keepThroughId);
  },

  async fetchHistory(
    sessionId: string,
    options: Pick<FetchHistoryOptions, 'limit' | 'offset'> = {},
  ): Promise<FetchHistoryResult> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // App-created sessions that never produced a provider transcript yet
    // (e.g. first message still streaming) simply have no history.
    if (!session.provider_session_id) {
      return {
        messages: [],
        total: 0,
        hasMore: false,
        offset: options.offset ?? 0,
        limit: options.limit ?? null,
      };
    }

    const provider = session.provider as LLMProvider;
    const providerSessions = providerRegistry.resolveProvider(provider).sessions;
    const providerSessionId = session.provider_session_id;
    const projectPath = session.project_path ?? '';
    const requestedLimit = options.limit ?? null;
    const requestedOffset = options.offset ?? 0;

    // Claude and Codex history readers parse `jsonl_path` itself, so a page
    // can be sliced from the stat-validated full-transcript cache instead of
    // re-parsing the whole file per request. Cursor and OpenCode read their
    // messages from elsewhere (store.db / shared SQLite), so that file's stat
    // says nothing about their history — they stay on the direct path.
    const transcriptPath = provider === 'claude' || provider === 'codex'
      ? session.jsonl_path
      : null;
    const fullHistory = await sessionHistoryCache.getFullHistory({
      sessionId,
      transcriptPath,
      loadFull: () => providerSessions.fetchHistory(sessionId, {
        limit: null,
        offset: 0,
        projectPath,
        providerSessionId,
      }),
    });

    let result: FetchHistoryResult;
    if (fullHistory) {
      // Providers slice with this same helper, so a cached page is identical
      // to what a direct `(limit, offset)` read would have returned.
      const { page, hasMore } = sliceTailPage(fullHistory.messages, requestedLimit, Math.max(0, requestedOffset));
      result = {
        ...fullHistory,
        messages: page,
        hasMore,
        offset: requestedOffset,
        limit: requestedLimit,
      };
    } else {
      result = await providerSessions.fetchHistory(sessionId, {
        limit: requestedLimit,
        offset: requestedOffset,
        projectPath,
        providerSessionId,
      });
    }

    return {
      ...result,
      // 앱 바깥(텔레그램)에서 들어온 메시지에 출처를 붙인다. 표시가 없는
      // 메시지는 그대로 둔다 — 대부분은 브라우저에서 친 것이다.
      messages: messageSourcesDb.annotateMessageSources(
        sessionId,
        result.messages.map((message) => ({
          ...message,
          sessionId,
        })),
      ),
    };
  },

  /**
   * Resolves one session (by app id, falling back to the provider-native id)
   * to its metadata plus the owning project.
   *
   * This backs deep links like `/session/:sessionId`: the frontend's paginated
   * project payloads only carry each project's first session page, so a
   * session opened directly by URL may not be present client-side at all —
   * this lookup is the authoritative way to learn which project owns it.
   */
  getSessionDetailsById(sessionId: string): SessionDetails {
    const session =
      sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const projectPath = session.project_path?.trim() ? session.project_path : null;
    const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;

    return {
      sessionId: session.session_id,
      provider: session.provider as LLMProvider,
      ...localModelField(session.claude_account_id),
      summary: session.custom_name?.trim() || '',
      createdAt: session.created_at ?? null,
      updatedAt: session.updated_at ?? null,
      lastActivity: session.updated_at ?? session.created_at ?? null,
      isArchived: Boolean(session.isArchived),
      project: project && projectPath
        ? {
            projectId: project.project_id,
            path: projectPath,
            fullPath: projectPath,
            displayName: resolveProjectDisplayName(projectPath, project.custom_project_name),
            isStarred: Boolean(project.isStarred),
            isArchived: Boolean(project.isArchived),
          }
        : null,
    };
  },

  /** 세션 하나의 자동 대화 줄이기 기준과, 지난번에 줄인 뒤로 쌓인 턴 수. */
  getSessionSettings(sessionId: string): SessionSettings {
    const state = sessionsDb.getAutoCompactState(sessionId);
    if (!state) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }
    return {
      autoCompactEveryTurns: state.everyTurns,
      autoCompactTokens: state.tokens,
      turnsSinceCompact: state.turnsSinceCompact,
    };
  },

  /** 넘어온 칸만 고친다. 범위를 벗어난 값은 400 으로 돌려보낸다. */
  updateSessionSettings(
    sessionId: string,
    changes: { autoCompactEveryTurns?: unknown; autoCompactTokens?: unknown },
  ): SessionSettings {
    this.getSessionSettings(sessionId);
    const everyTurns = changes.autoCompactEveryTurns === undefined
      ? undefined
      : parseAutoCompactSetting(changes.autoCompactEveryTurns, AUTO_COMPACT_MAX_EVERY_TURNS);
    if (everyTurns === null) {
      throw new AppError(`자동 압축 턴 기준은 0~${AUTO_COMPACT_MAX_EVERY_TURNS} 사이여야 합니다.`, {
        code: 'INVALID_AUTO_COMPACT_EVERY_TURNS',
        statusCode: 400,
      });
    }
    const tokens = changes.autoCompactTokens === undefined
      ? undefined
      : parseAutoCompactSetting(changes.autoCompactTokens, AUTO_COMPACT_MAX_TOKENS);
    if (tokens === null) {
      throw new AppError(`자동 압축 토큰 기준은 0~${AUTO_COMPACT_MAX_TOKENS} 사이여야 합니다.`, {
        code: 'INVALID_AUTO_COMPACT_TOKENS',
        statusCode: 400,
      });
    }
    sessionsDb.setAutoCompactSettings(sessionId, { everyTurns, tokens });
    return this.getSessionSettings(sessionId);
  },

  /**
   * Returns archived sessions with enough project metadata for the sidebar to
   * group, filter, open, and restore them without a per-row follow-up query.
   */
  listArchivedSessions(): ArchivedSessionListItem[] {
    const archivedSessions = sessionsDb.getArchivedSessions();
    const projectCache = new Map<string, ReturnType<typeof projectsDb.getProjectPath>>();

    return archivedSessions.map((session) => {
      const projectPath = session.project_path?.trim() ? session.project_path : null;
      let project = null;

      if (projectPath) {
        if (!projectCache.has(projectPath)) {
          projectCache.set(projectPath, projectsDb.getProjectPath(projectPath));
        }
        project = projectCache.get(projectPath) ?? null;
      }

      return {
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        ...localModelField(session.claude_account_id),
        projectId: project?.project_id ?? null,
        projectPath,
        projectDisplayName: resolveProjectDisplayName(projectPath, project?.custom_project_name),
        sessionTitle: session.custom_name?.trim() || session.session_id,
        createdAt: session.created_at ?? null,
        updatedAt: session.updated_at ?? null,
        lastActivity: session.updated_at ?? session.created_at ?? null,
        isProjectArchived: Boolean(project?.isArchived),
      };
    });
  },

  /**
   * Archives or permanently deletes one persisted session row by id.
   *
   * Soft-delete mirrors the project behavior by toggling `isArchived` so the
   * row disappears from active lists but remains restorable. Force-delete
   * optionally removes the transcript file before deleting the database row.
   */
  async deleteOrArchiveSessionById(
    sessionId: string,
    options: {
      force?: boolean;
      deletedFromDisk?: boolean;
    } = {},
  ): Promise<{ sessionId: string; action: 'archived' | 'deleted'; deletedFromDisk: boolean }> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (!options.force) {
      sessionsDb.updateSessionIsArchived(sessionId, true);
      return {
        sessionId,
        action: 'archived',
        deletedFromDisk: false,
      };
    }

    let removedFromDisk = false;
    if (options.deletedFromDisk) {
      // Every file the conversation has lived in, not just the one the row
      // points at now: editing a message on a provider that rewinds by
      // branching moves the session onto a copy and leaves the earlier
      // transcript behind. Deleting only the current one would leave the
      // replaced turns on disk, and unreachable through the app.
      const transcripts = [
        ...(session.jsonl_path ? [session.jsonl_path] : []),
        ...sessionsDb.getSupersededTranscriptPaths(sessionId),
      ];
      for (const transcript of transcripts) {
        removedFromDisk = (await removeFileIfExists(transcript)) || removedFromDisk;
      }
    }

    sessionsDb.clearSupersededProviderSessions(sessionId);
    const deleted = sessionsDb.deleteSessionById(sessionId);
    if (!deleted) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    return {
      sessionId,
      action: 'deleted',
      deletedFromDisk: removedFromDisk,
    };
  },

  /**
   * Restores one archived session back into the active sidebar lists.
   */
  restoreSessionById(sessionId: string): { sessionId: string; isArchived: false } {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    sessionsDb.updateSessionIsArchived(sessionId, false);
    return { sessionId, isArchived: false };
  },

  /**
   * Renames one session by id without requiring the caller to pass provider.
   */
  renameSessionById(sessionId: string, summary: string): { sessionId: string; summary: string } {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    sessionsDb.updateSessionCustomName(sessionId, summary);
    // 사이드바 밖(세션 설정 창, 다른 탭)에서 바꾼 이름도 목록과 헤더에 바로 반영되게 한다.
    void broadcastSessionUpserted(sessionId);
    return { sessionId, summary };
  },

  /**
   * 사이드바 "고정" 목록. 최근에 고정한 것부터, 보관된 대화와 보관된 프로젝트는 뺀다.
   * 대화 탭의 고정 칸과 프로젝트 트리(페이지 밖 고정 대화 포함)가 같은 목록을 쓴다.
   */
  listPinnedSessions(): PinnedSessionListItem[] {
    return sessionsDb.getPinnedSessions().map((session) => {
      const projectPath = session.project_path?.trim() ? session.project_path : null;
      return {
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        ...localModelField(session.claude_account_id),
        projectId: session.project_id ?? null,
        projectDisplayName: resolveProjectDisplayName(projectPath, session.custom_project_name),
        sessionTitle: session.custom_name?.trim() || session.session_id,
        lastActivity: session.updated_at ?? session.created_at ?? null,
        isPinned: true,
        forkedFromSessionId: session.forked_from_session_id ?? null,
        forkAncestors: session.forked_from_session_id ? sessionsDb.getForkAncestors(session.session_id) : [],
      };
    });
  },

  /**
   * 대화를 고정하거나 해제한다.
   *
   * 같은 값으로 여러 번 불러도 결과가 같다 — 이미 고정한 대화를 다시 고정해도 고정
   * 시각(순서)은 그대로다. 보관된 대화나 보관된 프로젝트의 대화는 고정할 수 없다(409).
   * 해제는 보관 여부와 상관없이 받는다.
   *
   * 고정 목록을 함께 돌려주지 않는다. 이 요청은 대화 하나를 짚어서 잠금 문이 응답을
   * 거르지 않으므로, 목록을 실으면 잠긴 다른 대화의 제목이 새어 나간다. 화면은 응답을
   * 받은 뒤 고정 목록(GET)을 다시 읽는다.
   */
  setSessionPinned(sessionId: string, isPinned: boolean): { sessionId: string; isPinned: boolean } {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (isPinned) {
      const project = session.project_path ? projectsDb.getProjectPath(session.project_path) : null;
      if (session.isArchived || project?.isArchived) {
        throw new AppError('Restore the archived session or project before pinning it.', {
          code: 'SESSION_ARCHIVED',
          statusCode: 409,
        });
      }
      if (!session.pinned_at) {
        sessionsDb.setSessionPinnedAt(sessionId, new Date().toISOString());
      }
    } else if (session.pinned_at) {
      sessionsDb.setSessionPinnedAt(sessionId, null);
    }

    return { sessionId, isPinned };
  },
};
