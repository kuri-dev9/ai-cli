import { getConnection } from '@/modules/database/connection.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';
import { DEFAULT_SESSION_AUTO_COMPACT_TOKENS } from '@/shared/auto-compact.js';
import { normalizeProjectPath } from '@/shared/utils.js';
import type { LLMProvider, SessionForkAncestor } from '@/shared/types.js';

type SessionRow = {
  session_id: string;
  provider: string;
  provider_session_id: string | null;
  project_path: string | null;
  jsonl_path: string | null;
  custom_name: string | null;
  /** Model this session runs with; NULL until the app records one for it. */
  model: string | null;
  /** Reasoning effort this session runs with; NULL until the app records one. */
  effort: string | null;
  /** Registered Claude account this session runs with; NULL means the server default. */
  claude_account_id: string | null;
  /** The app session this one was branched from; NULL unless it is a fork. */
  forked_from_session_id: string | null;
  /** 사이드바에 고정한 시각(ISO). NULL 이면 고정하지 않았다. */
  pinned_at: string | null;
  isArchived: number;
  created_at: string;
  updated_at: string;
};

/** 고정 목록 한 줄. 프로젝트가 지워졌으면 프로젝트 칸은 NULL 이다. */
type PinnedSessionRow = SessionRow & {
  project_id: string | null;
  custom_project_name: string | null;
};

/**
 * 같은 대화의 중복 행을 지우기 전에 그 행의 고정 시각을 읽는다.
 *
 * 감시기가 먼저 만든 행(provider id 로 된 행)을 앱 행으로 합칠 때 쓴다. 지워질 행에서
 * 고정했던 대화가 합쳐진 뒤에 고정에서 빠지지 않도록, 남는 행이 그 값을 이어받는다.
 */
function readPinnedAtOfReplacedRow(replacedSessionId: string, keptSessionId: string): string | null {
  if (replacedSessionId === keptSessionId) {
    return null;
  }
  const row = getConnection()
    .prepare('SELECT pinned_at FROM sessions WHERE session_id = ?')
    .get(replacedSessionId) as { pinned_at: string | null } | undefined;
  return row?.pinned_at ?? null;
}

/** 남는 행이 아직 고정되지 않았을 때만 지워진 행의 고정 시각을 옮긴다. */
function carryPinnedAt(keptSessionId: string, pinnedAt: string | null): void {
  if (!pinnedAt) {
    return;
  }
  getConnection()
    .prepare('UPDATE sessions SET pinned_at = COALESCE(pinned_at, ?) WHERE session_id = ?')
    .run(pinnedAt, keptSessionId);
}

/**
 * 폴더 목록을 "그 폴더와 그 아래가 아닌 세션" 조건으로 바꾼다.
 *
 * 접두어만 보면 `/a/llm-sim` 이 `/a/llm-sim-v2` 까지 잡으므로 구분자까지 붙여
 * 비교한다. LIKE 는 대소문자를 무시하고 `%`·`_` 를 해석하므로, 글자 그대로
 * 비교하는 `substr` 을 쓴다 — 화면 쪽 판정(`isPathInQuietFolders`)과 같은 규칙이다.
 * 경로가 없는 세션은 어느 폴더에도 속하지 않으므로 남긴다. NULL 을 그대로
 * 비교하면 NOT(...) 이 NULL 이 되어 오히려 빠져 버린다.
 */
function buildExcludedFoldersClause(excludedFolders: readonly string[]): { sql: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];

  for (const folder of excludedFolders) {
    const normalized = normalizeProjectPath(folder).replace(/[\\/]+$/, '');
    // 루트(`/`, `C:\`)는 모든 세션을 지우는 조건이 되므로 받지 않는다.
    if (!normalized || /^[A-Za-z]:$/.test(normalized)) {
      continue;
    }
    const prefix = `${normalized}${normalized.includes('\\') ? '\\' : '/'}`;
    clauses.push(
      `AND NOT (COALESCE(sessions.project_path, '') = ?
        OR substr(COALESCE(sessions.project_path, ''), 1, length(?)) = ?)`,
    );
    params.push(normalized, prefix, prefix);
  }

  return { sql: clauses.join('\n'), params };
}

type RecentSessionsPage = {
  sessions: SessionRow[];
  total: number;
};

const SESSION_ROW_COLUMNS =
  'session_id, provider, provider_session_id, project_path, jsonl_path, custom_name, model, effort, claude_account_id, forked_from_session_id, pinned_at, isArchived, created_at, updated_at';

const SQLITE_UTC_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function normalizeTimestamp(value?: string): string | null {
  if (!value) return null;

  // SQLite CURRENT_TIMESTAMP is stored as UTC without a timezone suffix.
  // Normalize it here so every session reader returns canonical ISO strings
  // and the sidebar never interprets fresh rows as local-time "hours old".
  const normalizedValue = SQLITE_UTC_TIMESTAMP_REGEX.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;

  const parsed = new Date(normalizedValue);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

function normalizeSessionRow<T extends SessionRow | null | undefined>(row: T): T {
  if (!row) {
    return row;
  }

  return {
    ...row,
    created_at: normalizeTimestamp(row.created_at) ?? row.created_at,
    updated_at: normalizeTimestamp(row.updated_at) ?? row.updated_at,
  };
}

function normalizeSessionRows(rows: SessionRow[]): SessionRow[] {
  return rows.map((row) => normalizeSessionRow(row) as SessionRow);
}

function normalizeProjectPathForProvider(provider: string, projectPath: string): string {
  void provider;
  return normalizeProjectPath(projectPath);
}

export const sessionsDb = {
  /**
   * Upserts one session row discovered on disk by a provider synchronizer.
   *
   * The given id is the provider-native session id. Rows are keyed by
   * `provider_session_id` so a session that was first created by the app
   * (with an app-allocated `session_id`) is updated in place once its
   * transcript shows up on disk, instead of producing a duplicate row. An
   * app-created row keeps its existing name; synchronizer names only update
   * rows that were themselves created by indexing provider storage.
   */
  createSession(
    providerSessionId: string,
    provider: string,
    projectPath: string,
    customName?: string,
    createdAt?: string,
    updatedAt?: string,
    jsonlPath?: string | null
  ): string {
    const db = getConnection();
    const createdAtValue = normalizeTimestamp(createdAt);
    const updatedAtValue = normalizeTimestamp(updatedAt);
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);

    // First, ensure the project path is recorded in the projects table,
    // since it's a foreign key in the sessions table.
    projectsDb.createProjectPath(normalizedProjectPath);

    const existing = db
      .prepare(
        `SELECT session_id FROM sessions
         WHERE provider_session_id = ? AND provider = ?
         LIMIT 1`
      )
      .get(providerSessionId, provider) as { session_id: string } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE sessions SET
           provider = ?,
           updated_at = COALESCE(?, CURRENT_TIMESTAMP),
           project_path = ?,
           jsonl_path = ?,
           isArchived = CASE WHEN ? IS NULL OR julianday(?) > julianday(updated_at) THEN 0 ELSE isArchived END,
           custom_name = CASE
             WHEN session_id <> provider_session_id AND custom_name IS NOT NULL THEN custom_name
             ELSE COALESCE(?, custom_name)
           END
         WHERE session_id = ?`
      ).run(
        provider,
        updatedAtValue,
        normalizedProjectPath,
        jsonlPath ?? null,
        updatedAtValue,
        updatedAtValue,
        customName ?? null,
        existing.session_id
      );

      return existing.session_id;
    }

    // Sessions created outside the app (directly via the provider CLI) are
    // keyed by the provider-native id for both columns. The ON CONFLICT path
    // covers legacy rows that predate the provider_session_id mapping.
    db.prepare(
      `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, project_path, jsonl_path, auto_compact_tokens, isArchived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))
       ON CONFLICT(session_id) DO UPDATE SET
         provider = excluded.provider,
         provider_session_id = excluded.provider_session_id,
         updated_at = excluded.updated_at,
         project_path = excluded.project_path,
         jsonl_path = excluded.jsonl_path,
         isArchived = CASE WHEN ? IS NULL OR julianday(excluded.updated_at) > julianday(sessions.updated_at) THEN 0 ELSE sessions.isArchived END,
         custom_name = CASE
           WHEN sessions.session_id <> sessions.provider_session_id AND sessions.custom_name IS NOT NULL
             THEN sessions.custom_name
           ELSE COALESCE(excluded.custom_name, sessions.custom_name)
         END`
    ).run(
      providerSessionId,
      provider,
      providerSessionId,
      customName ?? null,
      normalizedProjectPath,
      jsonlPath ?? null,
      DEFAULT_SESSION_AUTO_COMPACT_TOKENS,
      createdAtValue,
      updatedAtValue,
      updatedAtValue
    );

    return providerSessionId;
  },

  /**
   * Inserts one app-allocated session row before any provider run happens.
   *
   * The session gateway uses this when the frontend starts a brand-new chat:
   * `session_id` is the stable app-facing id, while `provider_session_id`
   * stays NULL until the provider runtime announces its own id and
   * `assignProviderSessionId` records the mapping. `customName` is derived
   * from the first visible CloudCLI message by the sessions service.
   */
  createAppSession(
    sessionId: string,
    provider: string,
    projectPath: string,
    customName?: string,
  ): string {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);

    projectsDb.createProjectPath(normalizedProjectPath);

    db.prepare(
      `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, project_path, jsonl_path, auto_compact_tokens, isArchived, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, NULL, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).run(sessionId, provider, customName ?? null, normalizedProjectPath, DEFAULT_SESSION_AUTO_COMPACT_TOKENS);

    return sessionId;
  },

  /**
   * Inserts a session that already has its provider artifact on disk.
   *
   * Unlike `createAppSession` this writes `provider_session_id` and
   * `jsonl_path` immediately, because a fork's transcript file exists before
   * the row does — and the filesystem watcher would otherwise index it as an
   * unrelated session under its own id.
   */
  createForkedSession(input: {
    sessionId: string;
    provider: string;
    projectPath: string;
    customName: string | null;
    providerSessionId: string;
    jsonlPath: string;
    forkedFromSessionId: string;
    model: string | null;
    effort: string | null;
  }): string {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(input.provider, input.projectPath);

    projectsDb.createProjectPath(normalizedProjectPath);

    // The watcher may already have created a row for the new transcript. Its
    // id is the provider-native one, which is what this row claims, so replace
    // it rather than leaving two sidebar entries for one conversation.
    db.transaction(() => {
      // 지울 행을 이미 고정해 두었다면 새 행이 그 고정을 이어받는다.
      const replacedPinnedAt = readPinnedAtOfReplacedRow(input.providerSessionId, input.sessionId);
      db.prepare('DELETE FROM sessions WHERE session_id = ? AND session_id <> ?')
        .run(input.providerSessionId, input.sessionId);
      db.prepare(
        `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, project_path, jsonl_path, model, effort, forked_from_session_id, auto_compact_tokens, pinned_at, isArchived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      ).run(
        input.sessionId,
        input.provider,
        input.providerSessionId,
        input.customName,
        normalizedProjectPath,
        input.jsonlPath,
        input.model,
        input.effort,
        input.forkedFromSessionId,
        DEFAULT_SESSION_AUTO_COMPACT_TOKENS,
        replacedPinnedAt,
      );
    })();

    return input.sessionId;
  },

  /**
   * Records the provider-native session id for one app-allocated session.
   *
   * If the filesystem watcher indexed the provider transcript before this
   * mapping was recorded (a duplicate row keyed by the provider id exists),
   * the duplicate is merged into the app row: its transcript path and name
   * are adopted and the duplicate row is removed. Runs in a transaction so
   * the sidebar can never observe both rows at once.
   */
  assignProviderSessionId(sessionId: string, providerSessionId: string): void {
    const db = getConnection();

    const merge = db.transaction(() => {
      const duplicate = db
        .prepare(
          `SELECT ${SESSION_ROW_COLUMNS} FROM sessions
           WHERE (session_id = ? OR provider_session_id = ?)
             AND session_id <> ?
           LIMIT 1`
        )
        .get(providerSessionId, providerSessionId, sessionId) as SessionRow | undefined;

      if (duplicate) {
        db.prepare('DELETE FROM sessions WHERE session_id = ?').run(duplicate.session_id);
        db.prepare(
          `UPDATE sessions SET
             provider_session_id = ?,
             jsonl_path = COALESCE(jsonl_path, ?),
             custom_name = COALESCE(custom_name, ?),
             pinned_at = COALESCE(pinned_at, ?),
             updated_at = CURRENT_TIMESTAMP
           WHERE session_id = ?`
        ).run(providerSessionId, duplicate.jsonl_path, duplicate.custom_name, duplicate.pinned_at, sessionId);
        return;
      }

      db.prepare(
        `UPDATE sessions SET
           provider_session_id = ?,
           updated_at = CURRENT_TIMESTAMP
         WHERE session_id = ?`
      ).run(providerSessionId, sessionId);
    });

    merge();
  },

  /**
   * Moves one session onto a different provider session and transcript.
   *
   * Only editing a message on a provider that has to branch to rewind (Codex)
   * does this — an ordinary run keeps the same provider session for its whole
   * life. `assignProviderSessionId` cannot be used for it: that one keeps the
   * existing `jsonl_path` on purpose, so a session repointed with it would
   * claim the new thread while still reading the old transcript.
   *
   * The watcher may already have indexed the new transcript under its own id.
   * That row is the same conversation this one is about to become, so it is
   * replaced rather than left behind as a second sidebar entry.
   */
  repointSessionToProviderSession(
    sessionId: string,
    input: {
      providerSessionId: string;
      jsonlPath: string;
      /**
       * Moves the session to another project in the same step. Only moving a
       * session between projects sets this; a rewind stays where it was.
       */
      projectPath?: string;
    },
  ): void {
    const db = getConnection();
    const session = input.projectPath ? this.getSessionById(sessionId) : null;
    const projectPath = input.projectPath && session
      ? normalizeProjectPathForProvider(session.provider, input.projectPath)
      : null;

    db.transaction(() => {
      if (projectPath) {
        // The project is a foreign key of the session row.
        projectsDb.createProjectPath(projectPath);
      }
      const replacedPinnedAt = readPinnedAtOfReplacedRow(input.providerSessionId, sessionId);
      db.prepare('DELETE FROM sessions WHERE session_id = ? AND session_id <> ?')
        .run(input.providerSessionId, sessionId);
      db.prepare(
        `UPDATE sessions SET
           provider_session_id = ?,
           jsonl_path = ?,
           project_path = COALESCE(?, project_path),
           updated_at = CURRENT_TIMESTAMP
         WHERE session_id = ?`
      ).run(input.providerSessionId, input.jsonlPath, projectPath, sessionId);
      carryPinnedAt(sessionId, replacedPinnedAt);
    })();
  },

  /**
   * Detaches a session from its provider session so the next run starts a new
   * one.
   *
   * Used when an edit replaces the very first prompt: there is no conversation
   * left to branch from, so the session starts over instead.
   */
  detachProviderSession(sessionId: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions SET
         provider_session_id = NULL,
         jsonl_path = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE session_id = ?`
    ).run(sessionId);
  },

  /**
   * Records that a session has left a provider session behind for good.
   *
   * The transcript stays on disk, which is deliberate — the abandoned attempt
   * is recoverable — but the indexer must not offer it back, and on a session
   * discovered from disk (whose app id *is* the provider id) rediscovering it
   * would repoint the row at the conversation the user edited away from.
   */
  markProviderSessionSuperseded(input: {
    providerSessionId: string;
    provider: string;
    sessionId: string;
    jsonlPath: string | null;
  }): void {
    const db = getConnection();
    db.prepare(
      `INSERT INTO superseded_provider_sessions (provider_session_id, provider, session_id, jsonl_path)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(provider_session_id, provider) DO UPDATE SET
         session_id = excluded.session_id,
         jsonl_path = excluded.jsonl_path,
         created_at = CURRENT_TIMESTAMP`
    ).run(input.providerSessionId, input.provider, input.sessionId, input.jsonlPath);
  },

  isProviderSessionSuperseded(providerSessionId: string, provider: string): boolean {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT 1 AS found FROM superseded_provider_sessions
         WHERE provider_session_id = ? AND provider = ?
         LIMIT 1`
      )
      .get(providerSessionId, provider) as { found: number } | undefined;

    return Boolean(row);
  },

  /**
   * Transcripts one session has left behind, for the caller that deletes a
   * conversation from disk.
   *
   * A conversation edited more than once has lived in more than one file, and
   * the session row only ever points at the newest.
   */
  getSupersededTranscriptPaths(sessionId: string): string[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT jsonl_path FROM superseded_provider_sessions
         WHERE session_id = ? AND jsonl_path IS NOT NULL`
      )
      .all(sessionId) as Array<{ jsonl_path: string }>;

    return rows.map((row) => row.jsonl_path);
  },

  /**
   * Forgets what a session left behind, once the session itself is gone.
   *
   * Without this the record outlives the row it was written for and keeps the
   * indexer refusing a transcript that no longer belongs to anything — a
   * conversation invisible to the app and impossible to delete through it.
   */
  clearSupersededProviderSessions(sessionId: string): void {
    const db = getConnection();
    db.prepare('DELETE FROM superseded_provider_sessions WHERE session_id = ?').run(sessionId);
  },

  /**
   * Records the model one session runs with.
   *
   * Called both when the user picks a model for the session and on every send,
   * so the row always reflects what the session last ran with and reopening it
   * restores that model instead of a catalog default.
   */
  setSessionModel(sessionId: string, model: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET model = ?
       WHERE session_id = ?`
    ).run(model, sessionId);
  },

  /**
   * Records the reasoning effort one session runs with.
   *
   * `default` is stored as an explicit choice rather than NULL so reopening
   * the session does not inherit a later per-provider effort preference.
   */
  setSessionEffort(sessionId: string, effort: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET effort = ?
       WHERE session_id = ?`
    ).run(effort, sessionId);
  },

  /**
   * Records which registered Claude account a session runs with.
   *
   * Written once, the first time a turn for the session carries a choice —
   * never afterward. Claude resumes a session from that account's own
   * transcript folder, so changing the account on an existing session would
   * make the resume target unreachable.
   */
  setSessionClaudeAccount(sessionId: string, claudeAccountId: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET claude_account_id = ?
       WHERE session_id = ?`
    ).run(claudeAccountId, sessionId);
  },

  updateSessionCustomName(sessionId: string, customName: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET custom_name = ?
       WHERE session_id = ?`
    ).run(customName, sessionId);
  },

  /** 자동 대화 줄이기 기준과 지난번에 줄인 뒤로 쌓인 턴 수. 세션이 없으면 `null`. */
  getAutoCompactState(sessionId: string): {
    everyTurns: number;
    tokens: number;
    turnsSinceCompact: number;
    /** 줄인 뒤 아직 한 턴도 돌지 않았는지. */
    awaitingTurnAfterCompact: boolean;
  } | null {
    const row = getConnection()
      .prepare(
        `SELECT auto_compact_every_turns AS everyTurns, auto_compact_tokens AS tokens,
                turns_since_compact AS turnsSinceCompact, compacted_awaiting_turn AS awaiting
         FROM sessions
         WHERE session_id = ?`
      )
      .get(sessionId) as {
        everyTurns: number | null;
        tokens: number | null;
        turnsSinceCompact: number | null;
        awaiting: number | null;
      } | undefined;
    if (!row) {
      return null;
    }
    return {
      everyTurns: Number(row.everyTurns ?? 0),
      tokens: Number(row.tokens ?? 0),
      turnsSinceCompact: Number(row.turnsSinceCompact ?? 0),
      awaitingTurnAfterCompact: Number(row.awaiting ?? 0) !== 0,
    };
  },

  /** 고친 칸만 적는다. `updated_at` 은 건드리지 않는다 — 설정을 바꿨다고 최근 대화 순서가 바뀌면 안 된다. */
  setAutoCompactSettings(sessionId: string, settings: { everyTurns?: number; tokens?: number }): void {
    const db = getConnection();
    if (settings.everyTurns !== undefined) {
      db.prepare('UPDATE sessions SET auto_compact_every_turns = ? WHERE session_id = ?').run(settings.everyTurns, sessionId);
    }
    if (settings.tokens !== undefined) {
      db.prepare('UPDATE sessions SET auto_compact_tokens = ? WHERE session_id = ?').run(settings.tokens, sessionId);
    }
  },

  /** 턴이 하나 돌았다. `/compact` 는 셈에서 빼고 대신 `resetTurnsSinceCompact` 를 부른다. */
  incrementTurnsSinceCompact(sessionId: string): void {
    getConnection()
      .prepare('UPDATE sessions SET turns_since_compact = COALESCE(turns_since_compact, 0) + 1, compacted_awaiting_turn = 0 WHERE session_id = ?')
      .run(sessionId);
  },

  resetTurnsSinceCompact(sessionId: string): void {
    getConnection().prepare('UPDATE sessions SET turns_since_compact = 0, compacted_awaiting_turn = 1 WHERE session_id = ?').run(sessionId);
  },

  getSessionById(sessionId: string): SessionRow | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(sessionId) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  /**
   * Resolves one session row through the provider-native id.
   *
   * The filesystem watcher only knows provider ids (they come from transcript
   * file names), so it uses this lookup to translate disk artifacts back to
   * the app-facing session row before broadcasting sidebar updates.
   */
  getSessionByProviderSessionId(providerSessionId: string): SessionRow | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE provider_session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(providerSessionId) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  /**
   * Finds the newest app-created session for a project that is still waiting
   * for its provider-native id to be recorded.
   *
   * Primary intention: OpenCode can expose a new session in its shared
   * `opencode.db` before the websocket runtime reports that same provider id
   * back to our app. At that moment the sidebar already has an optimistic
   * app-owned session row, but the watcher only knows the provider-native id.
   *
   * Without this lookup, the synchronizer would insert a second row keyed by
   * the provider id, then `assignProviderSessionId()` would merge it a moment
   * later. That eventually self-heals, but on slow networks the user can still
   * briefly see two sidebar sessions for the same conversation.
   *
   * This helper lets the synchronizer claim the pending app row first, so the
   * provider id is attached before any watcher-created row exists. The result
   * is simpler than frontend dedupe and keeps the race resolved at the source.
   */
  findLatestPendingAppSession(provider: string, projectPath: string): SessionRow | null {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE provider = ?
           AND project_path = ?
           AND provider_session_id IS NULL
           AND isArchived = 0
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT 1`
      )
      .get(provider, normalizedProjectPath) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  /**
   * 한 대화의 포크 조상을 부모 쪽으로 거슬러 올라가며 모은다(자기 자신은 빼고).
   *
   * Projects 페이지와 WebSocket 요약이 페이지 밖의 부모까지 트리로 이어 그리는 데 쓴다.
   * 보관됐거나 없는 부모, 프로젝트나 provider 가 다른 부모에서 멈춘다 — "다른 프로젝트로
   * 옮기기"는 안에서 다른 프로젝트로의 포크라서 그 부모는 이 트리에 속하지 않는다.
   * UNION 이 같은 행을 한 번만 넣으므로 메타데이터가 꼬여 순환이 있어도 끝난다.
   */
  getForkAncestors(sessionId: string): SessionForkAncestor[] {
    const rows = getConnection().prepare(
      `WITH RECURSIVE fork_ancestors AS (
         SELECT * FROM sessions WHERE session_id = ? AND isArchived = 0
         UNION
         SELECT parent.* FROM sessions AS parent
         JOIN fork_ancestors AS child
           ON parent.session_id = child.forked_from_session_id
          AND parent.project_path = child.project_path
          AND parent.provider = child.provider
         WHERE parent.isArchived = 0
       )
       SELECT ${SESSION_ROW_COLUMNS} FROM fork_ancestors WHERE session_id <> ?`
    ).all(sessionId, sessionId) as SessionRow[];

    return normalizeSessionRows(rows).map((row) => ({
      id: row.session_id,
      provider: row.provider as LLMProvider,
      summary: row.custom_name || '',
      lastActivity: row.updated_at ?? row.created_at,
      forkedFromSessionId: row.forked_from_session_id,
    }));
  },

  /**
   * 고정 시각을 쓰거나(고정) 지운다(해제). 대화의 활동 시각(updated_at)은 건드리지
   * 않아서 고정만으로 최근 목록 순서가 바뀌지 않는다. 바뀐 행이 있으면 true.
   */
  setSessionPinnedAt(sessionId: string, pinnedAt: string | null): boolean {
    return getConnection()
      .prepare('UPDATE sessions SET pinned_at = ? WHERE session_id = ?')
      .run(pinnedAt, sessionId).changes > 0;
  },

  /**
   * 사이드바에 보일 고정 대화를 최근에 고정한 것부터 돌려준다.
   *
   * 보관된 대화와 보관된 프로젝트의 대화는 뺀다. 고정 시각은 지우지 않으므로 되살리면
   * 다시 고정 목록에 나타난다.
   */
  getPinnedSessions(): PinnedSessionRow[] {
    const rows = getConnection()
      .prepare(
        `SELECT sessions.session_id, sessions.provider, sessions.provider_session_id, sessions.project_path,
                sessions.jsonl_path, sessions.custom_name, sessions.model, sessions.effort,
                sessions.claude_account_id, sessions.forked_from_session_id, sessions.pinned_at,
                sessions.isArchived, sessions.created_at, sessions.updated_at,
                projects.project_id, projects.custom_project_name
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE sessions.pinned_at IS NOT NULL
           AND sessions.isArchived = 0
           AND (projects.isArchived IS NULL OR projects.isArchived = 0)
         ORDER BY sessions.pinned_at DESC, sessions.session_id DESC`
      )
      .all() as PinnedSessionRow[];

    return rows.map((row) => ({ ...row, ...normalizeSessionRow(row as SessionRow) }));
  },

  getAllSessions(): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE isArchived = 0`
      )
      .all() as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * Returns one globally ordered page of visible conversations.
   *
   * Pagination happens after archived sessions and sessions belonging to an
   * archived project have been excluded. This keeps the sidebar feed complete
   * and correctly ordered across projects instead of flattening only the
   * per-project slices already loaded by the client.
   */
  /**
   * `excludedFolders` 는 그 폴더 자신과 그 아래 프로젝트의 세션을 페이지와 개수
   * 양쪽에서 뺀다. 사이드바 "대화" 탭이 조용한 폴더(자동 실행 세션)를 거르는 데
   * 쓴다 — 화면에서 거르면 한 페이지가 통째로 비어 버릴 수 있어서 여기서 거른다.
   */
  getRecentSessionsPage(limit: number, offset: number, excludedFolders: readonly string[] = []): RecentSessionsPage {
    const db = getConnection();
    const exclusion = buildExcludedFoldersClause(excludedFolders);
    const visibilityClause = `
      sessions.isArchived = 0
      AND (projects.isArchived IS NULL OR projects.isArchived = 0)
      ${exclusion.sql}
    `;
    const rows = db
      .prepare(
        `SELECT sessions.*
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}
         ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC,
                  sessions.session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...exclusion.params, limit, offset) as SessionRow[];
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}`
      )
      .get(...exclusion.params) as { count: number } | undefined;

    return {
      sessions: normalizeSessionRows(rows),
      total: Number(countRow?.count ?? 0),
    };
  },

  /**
   * Archived rows are intentionally queried separately so the caller can render
   * them in a dedicated view without reintroducing them into active session lists.
   */
  getArchivedSessions(): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE isArchived = 1
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC`
      )
      .all() as SessionRow[];

    return normalizeSessionRows(rows);
  },

  getSessionsByProjectPath(projectPath: string): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0`
      )
      .all(normalizedProjectPath) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * Permanent project deletion must see every session row for the path,
   * including archived ones, so their transcript files can be cleaned up.
   */
  getSessionsByProjectPathIncludingArchived(projectPath: string): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE project_path = ?`
      )
      .all(normalizedProjectPath) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  getSessionsByProjectPathPage(projectPath: string, limit: number, offset: number): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(normalizedProjectPath, limit, offset) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * 프로젝트 × provider 별 마지막 대화 시각. 한 번의 질의로 전부 집계한다.
   *
   * 사이드바 프로젝트 행이 "이 프로젝트에서 마지막으로 대화한 게 언제인지" 를
   * 보여주는 데 쓴다. 행마다 세션을 훑으면 프로젝트 수만큼 질의가 나가므로
   * 전체를 한 번에 묶어 돌려준다 — `idx_sessions_project_path` 를 타는 단일
   * 집계 패스다.
   *
   * provider 로 쪼개는 이유는 설정에서 꺼 둔 CLI 때문이다. 감춘 provider 의
   * 세션이 가장 최근이라 해서 그 시각을 그대로 보여주면, 사용자는 목록에
   * 없는 대화의 시각을 보게 된다. provider 별로 내려 두면 화면에서 켜 둔
   * 것만 골라 쓸 수 있다.
   *
   * 정렬·비교는 페이지 질의와 같은 `datetime(COALESCE(updated_at, created_at))`
   * 를 쓴다. 세션 행의 시각은 SQLite 기본 포맷과 ISO 문자열이 섞여 있어서
   * 문자열 비교로는 최댓값이 어긋난다.
   */
  getLastActivityByProjectPath(): Array<{ project_path: string; provider: string; last_activity: string }> {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT project_path,
                provider,
                MAX(datetime(COALESCE(updated_at, created_at))) AS last_activity
         FROM sessions
         WHERE project_path IS NOT NULL
           AND isArchived = 0
         GROUP BY project_path, provider`
      )
      .all() as Array<{ project_path: string | null; provider: string | null; last_activity: string | null }>;

    const aggregates: Array<{ project_path: string; provider: string; last_activity: string }> = [];

    for (const row of rows) {
      const lastActivity = normalizeTimestamp(row.last_activity ?? undefined);
      if (!row.project_path || !lastActivity) {
        continue;
      }

      aggregates.push({
        project_path: normalizeProjectPath(row.project_path),
        provider: row.provider || 'claude',
        last_activity: lastActivity,
      });
    }

    return aggregates;
  },

  countSessionsByProjectPath(projectPath: string): number {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0`
      )
      .get(normalizedProjectPath) as { count: number } | undefined;

    return Number(row?.count ?? 0);
  },

  deleteSessionsByProjectPath(projectPath: string): void {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    db.prepare(`DELETE FROM sessions WHERE project_path = ?`).run(normalizedProjectPath);
  },

  getSessionName(sessionId: string, provider: string): string | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT custom_name
         FROM sessions
         WHERE session_id = ? AND provider = ?`
      )
      .get(sessionId, provider) as { custom_name: string | null } | undefined;

    return row?.custom_name ?? null;
  },

  /**
   * Soft-delete and restore both use the same flag update so callers keep the
   * row, metadata, and file path intact while toggling visibility.
   */
  updateSessionIsArchived(sessionId: string, isArchived: boolean): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET isArchived = ?
       WHERE session_id = ?`
    ).run(isArchived ? 1 : 0, sessionId);
  },

  deleteSessionById(sessionId: string): boolean {
    const db = getConnection();
    return db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId).changes > 0;
  },

  /**
   * Lists every indexed session that claims a transcript file on disk.
   *
   * Only rows with a `jsonl_path` are returned, which deliberately excludes
   * app-created sessions still waiting for their first provider write and
   * OpenCode rows (whose transcripts all live inside one shared sqlite file).
   * Used by the session synchronizer to find rows whose transcript has been
   * deleted underneath the index, or whose transcript belongs to a provider
   * config directory that is no longer the active one.
   */
  getSessionsWithTranscriptPath(): Array<{ session_id: string; provider: string; jsonl_path: string }> {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, provider, jsonl_path
         FROM sessions
         WHERE jsonl_path IS NOT NULL AND jsonl_path <> ''`
      )
      .all() as Array<{ session_id: string; provider: string; jsonl_path: string }>;
  },
};
