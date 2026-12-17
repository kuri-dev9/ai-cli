import type { TFunction } from 'i18next';

import { hasHiddenProviders, isVisibleProvider, toProviderName } from '@/shared/providerVisibility';
import type {
  LLMProvider,
  Project,
  ProjectSession,
  ProjectSortOrder,
  SessionWithProvider,
  SettingsProject,
} from '@/shared/types';

// Presentation data the sidebar derives from a session before rendering its row.
type SessionViewModel = {
  isActive: boolean;
  sessionName: string;
  sessionTime: string;
  messageCount: number;
};

export const formatCompactAge = (
  dateString: string | null | undefined,
  currentTime: Date,
): string => {
  if (!dateString) return '';

  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return '';

  const minutes = Math.floor(Math.max(0, currentTime.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}hr` : `${Math.floor(hours / 24)}d`;
};

const getCreatedTimestamp = (session: SessionWithProvider): string => {
  return String(session.createdAt || session.created_at || '');
};

const getUpdatedTimestamp = (session: SessionWithProvider): string => {
  return String(session.lastActivity || '');
};

const getSessionProvider = (session: ProjectSession): LLMProvider => (
  toProviderName(session.__provider ?? session.provider)
);

const getSessionDate = (session: SessionWithProvider): Date => {
  return new Date(getUpdatedTimestamp(session) || getCreatedTimestamp(session) || 0);
};

export const getSessionName = (session: SessionWithProvider, t: TFunction): string => {
  return session.summary || session.name || t('projects.newSession');
};

const getSessionTime = (session: SessionWithProvider): string => {
  return getUpdatedTimestamp(session) || getCreatedTimestamp(session);
};

export const createSessionViewModel = (
  session: SessionWithProvider,
  currentTime: Date,
  t: TFunction,
): SessionViewModel => {
  const sessionDate = getSessionDate(session);
  const diffInMinutes = Math.floor((currentTime.getTime() - sessionDate.getTime()) / (1000 * 60));

  return {
    isActive: diffInMinutes < 10,
    sessionName: getSessionName(session, t),
    sessionTime: getSessionTime(session),
    messageCount: Number(session.messageCount || 0),
  };
};

/**
 * Cached against the project object, not its id.
 *
 * Every sidebar render asks for each project's sessions, and this builds a new
 * array of new session objects. Without the cache the array is a different
 * reference each time, which is enough on its own to defeat the memo boundary
 * on every project and session row. `useProjectsState` always replaces a
 * project rather than mutating it, so a stale entry is unreachable: a changed
 * project is a different key.
 */
const sortedSessionsByProject = new WeakMap<Project, SessionWithProvider[]>();

export const getAllSessions = (project: Project): SessionWithProvider[] => {
  const cached = sortedSessionsByProject.get(project);
  if (cached) {
    return cached;
  }

  const sessions = (project.sessions || []).map((session) => ({
    ...session,
    __provider: getSessionProvider(session),
  })).sort(
    (a, b) => getSessionDate(b).getTime() - getSessionDate(a).getTime(),
  );

  sortedSessionsByProject.set(project, sessions);
  return sessions;
};

/**
 * 설정에서 꺼 둔 CLI 의 세션을 화면에서만 가린 목록.
 *
 * **세션 데이터는 건드리지 않는다.** 여기서 거르는 것은 그리는 목록뿐이고, 원본
 * `project.sessions` 는 그대로 남는다. 그래서 다시 켜면 지난 대화가 전부 돌아오고,
 * 서버 페이지네이션의 offset(= 지금까지 받아 둔 세션 수)도 어긋나지 않는다.
 *
 * `getAllSessions` 와 같은 이유로 project 를 키로 캐시한다. 켜 둔 목록이 바뀌면
 * 캐시도 무효가 되어야 하므로 그 목록을 캐시 키에 함께 넣는다. 전부 켜져 있을 때는
 * `getAllSessions` 의 배열을 그대로 돌려주어 행 memo 경계를 유지한다.
 */
const visibleSessionsByProject = new WeakMap<Project, { key: string; sessions: SessionWithProvider[] }>();

export const getVisibleSessions = (
  project: Project,
  enabledProviders: readonly LLMProvider[],
): SessionWithProvider[] => {
  const allSessions = getAllSessions(project);
  if (!hasHiddenProviders(enabledProviders)) {
    return allSessions;
  }

  const key = enabledProviders.join(',');
  const cached = visibleSessionsByProject.get(project);
  if (cached && cached.key === key) {
    return cached.sessions;
  }

  const sessions = allSessions.filter((session) => enabledProviders.includes(session.__provider));
  visibleSessionsByProject.set(project, { key, sessions });
  return sessions;
};

/**
 * 프로젝트 행에 그릴 마지막 대화 시각(ISO). 보여 줄 게 없으면 빈 문자열.
 *
 * 두 곳을 합쳐서 본다.
 *
 * 1. 서버가 내려준 provider 별 집계(`lastActivityByProvider`). 프로젝트를 펼치기
 *    전에는 세션이 첫 페이지밖에 없어서 화면만으로는 계산할 수 없다 — 접힌
 *    프로젝트에 시각이 안 나오는 걸 막는 쪽이 이 값이다.
 * 2. 지금 들고 있는 세션 목록. 대화를 주고받는 동안 세션 행은 websocket 으로
 *    갱신되지만 집계는 다음 `/api/projects` 까지 그대로라, 방금 보낸 메시지가
 *    프로젝트 행에는 몇 분 전으로 남는다.
 *
 * 둘 다 켜 둔 provider 것만 본다. 감춰 둔 CLI 의 대화가 가장 최근이라고 그
 * 시각을 보여주면 사용자는 목록에 없는 대화의 시각을 보게 된다. 인자로 받는
 * `sessions` 는 이미 `getVisibleSessions` 로 걸러진 목록이다.
 */
/**
 * 마지막 대화 시각을 `2026-09-15 18:56` 로 적는다.
 *
 * 상대 표기(`<1m`, `2hr`)만으로는 "그래서 언제였는지" 를 알 수 없어서 절대
 * 시각을 함께 보여준다. 표시 기준은 보는 사람의 시간대다.
 */
export const formatAbsoluteDateTime = (value: string): string => {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const getVisibleLastActivity = (
  project: Project,
  sessions: SessionWithProvider[],
  enabledProviders: readonly LLMProvider[],
): string => {
  let latest = 0;
  let latestIso = '';

  const consider = (value: string) => {
    const time = new Date(value).getTime();
    if (!Number.isNaN(time) && time > latest) {
      latest = time;
      latestIso = value;
    }
  };

  const aggregates = project.lastActivityByProvider;
  if (aggregates) {
    for (const [provider, lastActivity] of Object.entries(aggregates)) {
      if (typeof lastActivity === 'string' && isVisibleProvider(provider, enabledProviders)) {
        consider(lastActivity);
      }
    }
  }

  for (const session of sessions) {
    const sessionTime = getSessionTime(session);
    if (sessionTime) {
      consider(sessionTime);
    }
  }

  return latestIso;
};

const getProjectLastActivity = (project: Project): Date => {
  const sessions = getAllSessions(project);
  if (sessions.length === 0) {
    return new Date(0);
  }

  return sessions.reduce((latest, session) => {
    const sessionDate = getSessionDate(session);
    return sessionDate > latest ? sessionDate : latest;
  }, new Date(0));
};

export const sortProjects = (
  projects: Project[],
  projectSortOrder: ProjectSortOrder,
): Project[] => {
  const byName = [...projects];

  byName.sort((projectA, projectB) => {
    // Star order now comes from backend `projects.isStarred`.
    const aStarred = Boolean(projectA.isStarred);
    const bStarred = Boolean(projectB.isStarred);

    if (aStarred && !bStarred) {
      return -1;
    }

    if (!aStarred && bStarred) {
      return 1;
    }

    if (projectSortOrder === 'date') {
      return getProjectLastActivity(projectB).getTime() - getProjectLastActivity(projectA).getTime();
    }

    return (projectA.displayName || projectA.projectId).localeCompare(projectB.displayName || projectB.projectId);
  });

  return byName;
};

export const filterProjects = (projects: Project[], searchFilter: string): Project[] => {
  const normalizedSearch = searchFilter.trim().toLowerCase();
  if (!normalizedSearch) {
    return projects;
  }

  return projects.filter((project) => {
    const displayName = (project.displayName || project.projectId).toLowerCase();
    // `project.path`/`fullPath` is the most useful search target now that the
    // folder-derived name is gone; fall back to displayName above.
    const searchPath = (project.path || project.fullPath || '').toLowerCase();
    return displayName.includes(normalizedSearch) || searchPath.includes(normalizedSearch);
  });
};

export const getTaskIndicatorStatus = (
  project: Project,
  mcpServerStatus: { hasMCPServer?: boolean; isConfigured?: boolean } | null,
) => {
  const projectConfigured = Boolean(project.taskmaster?.hasTaskmaster);
  const mcpConfigured = Boolean(mcpServerStatus?.hasMCPServer && mcpServerStatus?.isConfigured);

  if (projectConfigured && mcpConfigured) {
    return 'fully-configured';
  }

  if (projectConfigured) {
    return 'taskmaster-only';
  }

  if (mcpConfigured) {
    return 'mcp-only';
  }

  return 'not-configured';
};

export const normalizeProjectForSettings = (project: Project): SettingsProject => {
  const fallbackPath =
    typeof project.fullPath === 'string' && project.fullPath.length > 0
      ? project.fullPath
      : typeof project.path === 'string'
        ? project.path
        : '';

  // Legacy SettingsProject still expects a `name` field; use the projectId so
  // downstream consumers that rely on a stable identifier continue to work.
  return {
    name: project.projectId,
    displayName:
      typeof project.displayName === 'string' && project.displayName.trim().length > 0
        ? project.displayName
        : project.projectId,
    fullPath: fallbackPath,
    path:
      typeof project.path === 'string' && project.path.length > 0
        ? project.path
        : fallbackPath,
  };
};

/** Display names for the agents a session row can belong to, keyed by `getAgentMark`. */
export const PROVIDER_LABELS: Record<LLMProvider | 'local', string> = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  local: 'Local model',
};
