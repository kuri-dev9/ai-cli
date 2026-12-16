import { isIP } from 'node:net';

import { projectsDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import type { IProviderMcp } from '@/shared/interfaces.js';
import type { ProviderMcpServer } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * 직접 만든 MCP 서버의 버전 확인·업데이트·재시작·관리 화면 주소. 규격은
 * `docs/local/mcp-manage-api.md` 에 있고, 그 규격으로 답하는 서버만 목록에 나온다.
 */
const MANAGE_PROTOCOL = 'mcp-manage/1';
const REQUEST_TIMEOUT_MS = 3_000;
/** 재시작을 누른 뒤 이만큼은 응답이 없어도 고장이 아니라 재시작 중으로 본다. */
const RESTART_GRACE_MS = 90_000;
/**
 * 업데이트가 프로세스나 컨테이너를 통째로 바꾸는 동안 답이 없는 것도 업데이트 중으로 본다.
 * 새 버전이 뜨지 못하면 기다렸다가 되돌리는 데만 2분 넘게 걸리므로 넉넉히 둔다.
 */
const UPDATE_GRACE_MS = 5 * 60_000;

export type McpManageAction = 'update' | 'restart';

type ManagedMcpServer = {
  /** MCP 주소의 origin. 같은 서버가 여러 CLI 에 등록돼 있어도 하나로 묶는다. */
  id: string;
  /** 설정에 적힌 이름. */
  name: string;
  /** 서버가 스스로 알려 주는 한 줄 설명. */
  description?: string;
  version: string | null;
  latest: string | null;
  adminUrl: string | null;
  actions: McpManageAction[];
  state: 'idle' | 'updating' | 'restarting' | 'failed' | 'offline';
  step?: string;
  error?: string;
  /** 지금 업데이트할 수 없는 이유. 이때 `actions` 에 update 가 없다. */
  updateUnavailable?: string;
  restartRequired: boolean;
};

type ManageTarget = { id: string; name: string; headers: Record<string, string> };

/** 한 번이라도 규격대로 답한 서버. 꺼져 있을 때도 무엇이 꺼졌는지 보여주려고 기억한다. */
type KnownServer = { server: ManagedMcpServer; startedAt: string | null; seenAt: number };

type McpManageDependencies = {
  listServers(): Promise<ProviderMcpServer[]>;
  request(url: string, init: RequestInit): Promise<Response>;
  environment: NodeJS.ProcessEnv;
  now(): number;
};

const readString = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * 이 컴퓨터나 사설망의 서버만 묻는다. 남이 운영하는 MCP 서버에 규격에도 없는 요청을
 * 인증 정보와 함께 보내지 않기 위해서다.
 */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') return true;
  return isIP(host) === 4 && /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./u.test(host);
}

/** CLI 가 MCP 에 붙을 때와 같은 헤더. Codex 는 값 대신 환경 변수 이름을 적어 둔다. */
function buildHeaders(server: ProviderMcpServer, environment: NodeJS.ProcessEnv): Record<string, string> {
  const headers: Record<string, string> = { ...server.headers };
  for (const [name, variable] of Object.entries(server.envHttpHeaders ?? {})) {
    const value = environment[variable];
    if (value) headers[name] = value;
  }
  const token = server.bearerTokenEnvVar ? environment[server.bearerTokenEnvVar] : undefined;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function collectTargets(servers: ProviderMcpServer[], environment: NodeJS.ProcessEnv): ManageTarget[] {
  const targets = new Map<string, ManageTarget>();
  for (const server of servers) {
    // `cloudcli-` 는 이 앱이 스스로 넣은 것이다.
    if (!server.url || server.name.startsWith('cloudcli-')) continue;
    let url: URL;
    try {
      url = new URL(server.url);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(url.protocol) || !isPrivateHost(url.hostname)) continue;
    const headers = buildHeaders(server, environment);
    const known = targets.get(url.origin);
    // 어느 CLI 에는 키 없이 등록돼 있을 수 있어, 헤더가 있는 쪽을 쓴다.
    if (!known) targets.set(url.origin, { id: url.origin, name: server.name, headers });
    else if (Object.keys(known.headers).length === 0) known.headers = headers;
  }
  return [...targets.values()];
}

/** 화면이 그대로 링크로 여므로 http(s) 만 받는다. `/ui/` 같은 상대 주소는 MCP 주소에 붙인다. */
function resolveAdminUrl(value: unknown, origin: string): string | null {
  const raw = readString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw, origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function parseStatus(body: unknown, target: ManageTarget, seenAt: number): KnownServer | null {
  if (!body || typeof body !== 'object') return null;
  const status = body as Record<string, unknown>;
  if (status.protocol !== MANAGE_PROTOCOL) return null;
  const version = readString(status.version);
  const latest = readString(status.latest);
  const actions = Array.isArray(status.actions) ? status.actions : [];
  return {
    seenAt,
    startedAt: readString(status.startedAt),
    server: {
      id: target.id,
      name: target.name,
      description: readString(status.description)?.slice(0, 200),
      version,
      latest: latest === version ? null : latest,
      adminUrl: resolveAdminUrl(status.adminUrl, target.id),
      actions: (['update', 'restart'] as const).filter((action) => actions.includes(action)),
      state: (['updating', 'restarting', 'failed'] as const).find((state) => state === status.state) ?? 'idle',
      step: readString(status.step) ?? undefined,
      error: readString(status.error) ?? undefined,
      updateUnavailable: readString(status.updateUnavailable) ?? undefined,
      restartRequired: status.restartRequired === true,
    },
  };
}

/** MCP 설정 화면과 사이드바 알림이 함께 쓰는 서비스를 만든다. 테스트는 가짜 요청을 넣는다. */
export function createMcpManageService(dependencies: McpManageDependencies) {
  const known = new Map<string, KnownServer>();
  /** 재시작을 부탁한 서버와, 그때 돌던 프로세스의 시작 시각. 이 값이 바뀌면 재시작이 끝난 것이다. */
  const restarts = new Map<string, { until: number; startedAt: string | null }>();

  const send = (target: ManageTarget, path: string, method: 'GET' | 'POST') => dependencies.request(`${target.id}${path}`, {
    method,
    // 브라우저의 다른 사이트가 이 주소로 몰래 요청하는 것을 서버가 가려낼 수 있게 하는 표시다.
    headers: { ...target.headers, Accept: 'application/json', 'X-MCP-Manage': '1' },
    // 인증 헤더가 설정에 없는 곳으로 따라가지 않게 한다.
    redirect: 'manual',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const readServer = async (target: ManageTarget): Promise<ManagedMcpServer | null> => {
    const restart = restarts.get(target.id);
    const isWithinGrace = restart !== undefined && dependencies.now() < restart.until;
    let current: KnownServer | null = null;
    let isReachable = false;
    try {
      const response = await send(target, '/manage/status', 'GET');
      isReachable = true;
      current = response.ok ? parseStatus(await response.json(), target, dependencies.now()) : null;
    } catch {
      // 꺼져 있거나, JSON 이 아닌 답을 준 것이다. 아래에서 나눠 본다.
    }

    if (current) {
      known.set(target.id, current);
      if (!restart) return current.server;
      // 시작 시각이 그대로면 아직 예전 프로세스가 답한 것이다.
      const hasRestarted = current.startedAt !== null && current.startedAt !== restart.startedAt;
      if (!hasRestarted && isWithinGrace && current.server.state !== 'failed') return { ...current.server, state: 'restarting' };
      restarts.delete(target.id);
      return current.server;
    }

    const remembered = known.get(target.id);
    if (remembered?.server.state === 'updating' && dependencies.now() - remembered.seenAt < UPDATE_GRACE_MS) {
      return remembered.server;
    }
    // 규격을 모르는 서버다. 답은 하는데 예전에 알던 서버라면 규격을 뺀 것이니 잊는다.
    if (!remembered || (isReachable && !isWithinGrace)) {
      known.delete(target.id);
      return null;
    }
    if (isWithinGrace) return { ...remembered.server, state: 'restarting' };
    restarts.delete(target.id);
    return { ...remembered.server, state: 'offline', step: undefined, error: undefined };
  };

  const listTargets = async () => collectTargets(await dependencies.listServers(), dependencies.environment);

  return {
    async listManagedServers(): Promise<ManagedMcpServer[]> {
      const servers = await Promise.all((await listTargets()).map(readServer));
      return servers.filter((server): server is ManagedMcpServer => server !== null);
    },

    /** 업데이트·재시작을 부탁한다. 주소는 요청에서 받지 않고 설정에 등록된 것 중에서 찾는다. */
    async runAction(id: string, action: McpManageAction): Promise<void> {
      const target = (await listTargets()).find((candidate) => candidate.id === id);
      // 이 앱이 막 재시작해 아직 아무것도 모르면 먼저 물어본다.
      if (target && !known.has(id)) await readServer(target);
      const remembered = known.get(id);
      if (!target || !remembered?.server.actions.includes(action)) {
        throw new AppError('이 MCP 서버는 그 작업을 지원하지 않습니다', { code: 'MCP_MANAGE_UNSUPPORTED', statusCode: 404 });
      }
      let response: Response;
      try {
        response = await send(target, `/manage/${action}`, 'POST');
      } catch {
        throw new AppError('MCP 서버가 응답하지 않습니다', { code: 'MCP_MANAGE_UNREACHABLE', statusCode: 502 });
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: unknown } | null;
        throw new AppError(readString(body?.error) ?? `MCP 서버가 거절했습니다 (HTTP ${response.status})`, {
          code: 'MCP_MANAGE_REJECTED',
          statusCode: 502,
        });
      }
      if (action === 'restart') {
        restarts.set(id, { until: dependencies.now() + RESTART_GRACE_MS, startedAt: remembered.startedAt });
      }
    },
  };
}

/**
 * 모든 CLI 에 등록된 MCP 서버. 한 프로젝트에만 등록한 것(local·project)도 설정 화면에 카드로
 * 나오므로 프로젝트마다 읽는다. 설정 하나가 깨져 있어도 나머지는 보여준다.
 */
export async function listConfiguredServers(
  mcps: Pick<IProviderMcp, 'listServersForScope'>[],
  projectPaths: string[],
): Promise<ProviderMcpServer[]> {
  const results = await Promise.allSettled(mcps.flatMap((mcp) => [
    mcp.listServersForScope('user'),
    ...projectPaths.flatMap((workspacePath) => [
      mcp.listServersForScope('local', { workspacePath }),
      mcp.listServersForScope('project', { workspacePath }),
    ]),
  ]));
  return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
}

export const mcpManageService = createMcpManageService({
  listServers: () => listConfiguredServers(
    providerRegistry.listProviders().map((provider) => provider.mcp),
    projectsDb.getProjectPaths().map((project) => project.project_path),
  ),
  request: (url, init) => fetch(url, init),
  environment: process.env,
  now: () => Date.now(),
});
