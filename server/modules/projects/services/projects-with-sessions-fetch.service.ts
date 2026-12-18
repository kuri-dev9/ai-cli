import fs from 'node:fs/promises';
import path from 'node:path';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import { localModelField, sessionSynchronizerService } from '@/modules/providers/index.js';
import { WS_OPEN_STATE, connectedClients } from '@/modules/websocket/index.js';
import type { RealtimeClientConnection, SessionForkAncestor, SessionLocalModel } from '@/shared/types.js';
import { AppError, normalizeProjectPath } from '@/shared/utils.js';

type SessionSummary = {
  id: string;
  provider: string;
  /** 로컬 모델과의 대화. provider 는 `claude` 라 화면이 이것으로 이름과 아이콘을 고른다. */
  localModel?: SessionLocalModel;
  summary: string;
  messageCount: number;
  lastActivity: string;
  /** 사이드바에 고정한 대화인지. */
  isPinned: boolean;
  /** 갈라 낸 원래 대화의 앱 id. 포크가 아니면 null. */
  forkedFromSessionId: string | null;
  /** 페이지 밖의 같은 프로젝트 조상. 페이지 offset 에 세지 않는다. */
  forkAncestors: SessionForkAncestor[];
};

type SessionRepositoryRow = {
  provider: string;
  session_id: string;
  custom_name?: string | null;
  claude_account_id?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  forked_from_session_id?: string | null;
  pinned_at?: string | null;
};

/**
 * 이 프로젝트에서 provider 별로 마지막으로 대화한 시각(ISO).
 *
 * 사이드바가 프로젝트 행에 마지막 대화 시각을 그리는 데 쓴다. 프로젝트 행은
 * 펼치기 전에도 보이는데 세션은 첫 페이지만 내려가므로, 화면에서 계산하면
 * 접힌 프로젝트나 페이지 밖의 세션이 빠진다. 그래서 서버가 세션 전체를 집계해
 * 함께 내려준다.
 */
type ProjectLastActivityByProvider = Record<string, string>;

export type ProjectListItem = {
  projectId: string;
  path: string;
  displayName: string;
  fullPath: string;
  isStarred: boolean;
  sessions: SessionSummary[];
  lastActivityByProvider: ProjectLastActivityByProvider;
  sessionMeta: {
    hasMore: boolean;
    total: number;
  };
};

export type ArchivedProjectListItem = ProjectListItem & {
  isArchived: true;
};

type ProgressUpdate = {
  phase: 'loading' | 'complete';
  current: number;
  total: number;
  currentProject?: string;
};

type GetProjectsWithSessionsOptions = {
  skipSynchronization?: boolean;
  sessionsLimit?: number;
  sessionsOffset?: number;
};

type SessionPaginationOptions = {
  limit?: number;
  offset?: number;
};

type ProjectSessionsPageResult = {
  sessions: SessionSummary[];
  total: number;
  hasMore: boolean;
};

export type ProjectSessionsPageApiView = {
  projectId: string;
  sessions: SessionSummary[];
  sessionMeta: {
    hasMore: boolean;
    total: number;
  };
};

const DEFAULT_PROJECT_SESSIONS_PAGE_SIZE = 20;
const MAX_PROJECT_SESSIONS_PAGE_SIZE = 200;

/**
 * Generate better display name from path.
 */
export async function generateDisplayName(projectName: string, actualProjectDir: string | null = null): Promise<string> {
  // Use actual project directory if provided, otherwise decode from project name.
  const projectPath = actualProjectDir || projectName.replace(/-/g, '/');

  // Try to read package.json from the project path.
  try {
    const packageJsonPath = path.join(projectPath, 'package.json');
    const packageData = await fs.readFile(packageJsonPath, 'utf8');
    const packageJson = JSON.parse(packageData) as { name?: string };

    // Return the name from package.json if it exists.
    if (packageJson.name) {
      return packageJson.name;
    }
  } catch {
    // Fall back to path-based naming if package.json doesn't exist or can't be read.
  }

  // If it starts with /, it's an absolute path.
  if (projectPath.startsWith('/')) {
    const parts = projectPath.split('/').filter(Boolean);
    // Return only the last folder name.
    return parts[parts.length - 1] || projectPath;
  }

  return projectPath;
}

function normalizeSessionPagination(options: SessionPaginationOptions = {}): { limit: number; offset: number } {
  const rawLimit = Number.isFinite(options.limit) ? Math.floor(Number(options.limit)) : DEFAULT_PROJECT_SESSIONS_PAGE_SIZE;
  const rawOffset = Number.isFinite(options.offset) ? Math.floor(Number(options.offset)) : 0;

  return {
    limit: Math.min(Math.max(1, rawLimit), MAX_PROJECT_SESSIONS_PAGE_SIZE),
    offset: Math.max(0, rawOffset),
  };
}

function mapSessionRowToSummary(row: SessionRepositoryRow): SessionSummary {
  return {
    id: row.session_id,
    provider: row.provider,
    ...localModelField(row.claude_account_id),
    summary: row.custom_name || '',
    messageCount: 0,
    lastActivity: row.updated_at ?? row.created_at ?? new Date().toISOString(),
    isPinned: Boolean(row.pinned_at),
    forkedFromSessionId: row.forked_from_session_id ?? null,
    // 포크가 아닌 대화는 조상이 없으니 재귀 질의를 건너뛴다.
    forkAncestors: row.forked_from_session_id ? sessionsDb.getForkAncestors(row.session_id) : [],
  };
}

/**
 * 한 페이지의 요약으로 바꾸면서, 이미 이 페이지에 있는 대화는 조상 목록에서 뺀다.
 * 조상은 페이지 밖의 부모를 이어 그리기 위한 것이라 같은 대화를 두 번 실을 필요가 없다.
 */
function mapSessionRowsToPageSummaries(rows: SessionRepositoryRow[]): SessionSummary[] {
  const pageIds = new Set(rows.map((row) => row.session_id));
  return rows.map((row) => {
    const summary = mapSessionRowToSummary(row);
    if (!summary.forkAncestors.some((ancestor) => pageIds.has(ancestor.id))) {
      return summary;
    }
    return { ...summary, forkAncestors: summary.forkAncestors.filter((ancestor) => !pageIds.has(ancestor.id)) };
  });
}

/**
 * 세션 목록에서 provider 별 최신 시각을 뽑는다.
 *
 * 세션을 전부 들고 있는 경우(보관된 프로젝트)에만 쓴다. 활성 프로젝트 목록은
 * 세션을 한 페이지만 읽으므로 DB 집계를 쓴다.
 */
function buildLastActivityByProvider(sessions: SessionSummary[]): ProjectLastActivityByProvider {
  const lastActivityByProvider: ProjectLastActivityByProvider = {};

  for (const session of sessions) {
    const provider = session.provider || 'claude';
    const current = lastActivityByProvider[provider];
    if (!current || new Date(session.lastActivity).getTime() > new Date(current).getTime()) {
      lastActivityByProvider[provider] = session.lastActivity;
    }
  }

  return lastActivityByProvider;
}

/**
 * 프로젝트 경로 → provider 별 마지막 대화 시각. 목록 전체에 한 번만 질의한다.
 */
function readLastActivityByProjectPath(): Map<string, ProjectLastActivityByProvider> {
  const byProjectPath = new Map<string, ProjectLastActivityByProvider>();

  for (const row of sessionsDb.getLastActivityByProjectPath()) {
    const existing = byProjectPath.get(row.project_path);
    if (existing) {
      existing[row.provider] = row.last_activity;
      continue;
    }

    byProjectPath.set(row.project_path, { [row.provider]: row.last_activity });
  }

  return byProjectPath;
}

function readProjectSessionsIncludingArchived(projectPath: string): ProjectSessionsPageResult {
  const rows = sessionsDb.getSessionsByProjectPathIncludingArchived(projectPath) as SessionRepositoryRow[];

  return {
    sessions: mapSessionRowsToPageSummaries(rows),
    total: rows.length,
    hasMore: false,
  };
}

/**
 * Reads one paginated project session slice from the DB and groups rows by provider.
 */
function readProjectSessionsPageByPath(
  projectPath: string,
  options: SessionPaginationOptions = {},
): ProjectSessionsPageResult {
  const pagination = normalizeSessionPagination(options);
  const rows = sessionsDb.getSessionsByProjectPathPage(
    projectPath,
    pagination.limit,
    pagination.offset,
  ) as SessionRepositoryRow[];
  const total = sessionsDb.countSessionsByProjectPath(projectPath);

  return {
    sessions: mapSessionRowsToPageSummaries(rows),
    total,
    hasMore: pagination.offset + rows.length < total,
  };
}

// Broadcast progress to all connected WebSocket clients.
// Uses the unified `kind` envelope like every other websocket frame.
function broadcastProgress(progress: ProgressUpdate) {
  const message = JSON.stringify({
    kind: 'loading_progress',
    ...progress,
  });

  connectedClients.forEach((client: RealtimeClientConnection) => {
    if (client.readyState === WS_OPEN_STATE) {
      client.send(message);
    }
  });
}

/**
 * Reads all projects from DB and returns normalized session summaries.
 */
export async function getProjectsWithSessions(
  options: GetProjectsWithSessionsOptions = {}
): Promise<ProjectListItem[]> {
  if (!options.skipSynchronization) {
    await sessionSynchronizerService.synchronizeSessions();
  }

  const projectRows = projectsDb.getProjectPaths() as Array<{
    project_id: string;
    project_path: string;
    custom_project_name?: string | null;
    isStarred?: number;
  }>;
  const totalProjects = projectRows.length;
  const lastActivityByProjectPath = readLastActivityByProjectPath();
  const projects: ProjectListItem[] = [];
  let processedProjects = 0;

  for (const row of projectRows) {
    processedProjects += 1;

    const projectId = row.project_id;
    const projectPath = row.project_path;

    broadcastProgress({
      phase: 'loading',
      current: processedProjects,
      total: totalProjects,
      currentProject: projectPath,
    });

    const displayName =
      row.custom_project_name && row.custom_project_name.trim().length > 0
        ? row.custom_project_name
        : await generateDisplayName(path.basename(projectPath) || projectPath, projectPath);

    const sessionsPage = readProjectSessionsPageByPath(projectPath, {
      limit: options.sessionsLimit,
      offset: options.sessionsOffset,
    });

    projects.push({
      projectId,
      path: projectPath,
      displayName,
      fullPath: projectPath,
      isStarred: Boolean(row.isStarred),
      sessions: sessionsPage.sessions,
      lastActivityByProvider: lastActivityByProjectPath.get(normalizeProjectPath(projectPath)) ?? {},
      sessionMeta: {
        hasMore: sessionsPage.hasMore,
        total: sessionsPage.total,
      },
    });
  }

  broadcastProgress({
    phase: 'complete',
    current: totalProjects,
    total: totalProjects,
  });

  return projects;
}

/**
 * Reads archived projects from DB and includes every session row for each
 * project path, because an archived workspace should surface all preserved
 * conversation history in the archive view regardless of each session's flag.
 */
export async function getArchivedProjectsWithSessions(
  options: Pick<GetProjectsWithSessionsOptions, 'skipSynchronization'> = {},
): Promise<ArchivedProjectListItem[]> {
  if (!options.skipSynchronization) {
    await sessionSynchronizerService.synchronizeSessions();
  }

  const projectRows = projectsDb.getArchivedProjectPaths() as Array<{
    project_id: string;
    project_path: string;
    custom_project_name?: string | null;
    isStarred?: number;
  }>;

  const archivedProjects: ArchivedProjectListItem[] = [];

  for (const row of projectRows) {
    const displayName =
      row.custom_project_name && row.custom_project_name.trim().length > 0
        ? row.custom_project_name
        : await generateDisplayName(path.basename(row.project_path) || row.project_path, row.project_path);

    const sessionsPage = readProjectSessionsIncludingArchived(row.project_path);

    archivedProjects.push({
      projectId: row.project_id,
      path: row.project_path,
      displayName,
      fullPath: row.project_path,
      isStarred: Boolean(row.isStarred),
      isArchived: true,
      sessions: sessionsPage.sessions,
      lastActivityByProvider: buildLastActivityByProvider(sessionsPage.sessions),
      sessionMeta: {
        hasMore: sessionsPage.hasMore,
        total: sessionsPage.total,
      },
    });
  }

  return archivedProjects;
}

/**
 * Loads one paginated session slice for a specific project id.
 */
export async function getProjectSessionsPage(
  projectId: string,
  options: SessionPaginationOptions = {},
): Promise<ProjectSessionsPageApiView> {
  const projectRow = projectsDb.getProjectById(projectId);
  if (!projectRow) {
    throw new AppError(`Project "${projectId}" was not found.`, {
      code: 'PROJECT_NOT_FOUND',
      statusCode: 404,
    });
  }

  const sessionsPage = readProjectSessionsPageByPath(projectRow.project_path, options);
  return {
    projectId: projectRow.project_id,
    sessions: sessionsPage.sessions,
    sessionMeta: {
      hasMore: sessionsPage.hasMore,
      total: sessionsPage.total,
    },
  };
}
