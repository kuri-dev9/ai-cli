import path from 'node:path';

import { AppError } from '@/shared/utils.js';

type LockState = {
  passwordHash: string | null;
  /** `project:<id>` 또는 `group:<id>`. */
  locks: string[];
  /** 브라우저(쿠키 해시)마다 푼 잠금. 다시 잠그기 전까지 남는다. */
  grants: Record<string, string[]>;
};

type ProjectRow = { project_id: string; project_path: string };

type ProjectLocksDependencies = {
  readState(): string | null;
  writeState(value: string): void;
  /** 보관한 것까지 모두. 보관함으로 옮긴다고 잠금이 풀리면 안 된다. */
  listProjects(): ProjectRow[];
  /** projectId → 사이드바 그룹 id. */
  readGroupAssignments(): Record<string, string>;
  /** 세션이나 룸 id 가 속한 폴더. 모르는 id 면 null. */
  findConversationPath(id: string): string | null;
  hashPassword(password: string): Promise<string>;
  comparePassword(password: string, passwordHash: string): Promise<boolean>;
  isAccountPassword(password: string): Promise<boolean>;
  /** 잠금이 바뀌었다고 열려 있는 화면에 알린다. */
  announceChange(): void;
  now(): number;
};

/** 한 브라우저에서 지금 닫혀 있는 것들. */
export type LockView = {
  /** 잠긴 프로젝트 id → 그것을 막고 있는 잠금. 그룹이나 원래 저장소의 잠금일 수 있다. */
  lockKeys: ReadonlyMap<string, string>;
  isPathLocked(targetPath: string): boolean;
  /** 프로젝트·세션·룸 id 어느 것이든 받는다. */
  isIdLocked(id: string): boolean;
  /** 이 id 로 폴더 하나를 짚을 수 있으면 그 폴더. 상대 경로를 풀 때 쓴다. */
  resolvePath(id: string): string | null;
  /** 잠긴 폴더 중 안쪽에 열린 프로젝트가 없는 것. 목록을 페이지로 자르기 전에 뺀다. */
  excludableFolders: readonly string[];
};

const MIN_PASSWORD_LENGTH = 4;
const MAX_FAILURES = 5;
const FAILURE_WAIT_MS = 30_000;
/** 화면 하나를 여는 동안의 여러 요청이 같은 계산을 나눠 쓰게 한다. */
const VIEW_TTL_MS = 1_500;

const isCaseInsensitive = process.platform === 'darwin' || process.platform === 'win32';
const normalize = (value: string) => {
  const resolved = path.resolve(value);
  return isCaseInsensitive ? resolved.toLowerCase() : resolved;
};
const isInside = (target: string, root: string) => target === root || target.startsWith(root + path.sep);

const fail = (message: string, code: string, statusCode = 400) => new AppError(message, { code, statusCode });

/** 프로젝트와 사이드바 그룹의 잠금, 브라우저마다 푼 기록을 다룬다. */
export function createProjectLocksService(dependencies: ProjectLocksDependencies) {
  let cachedState: LockState | null = null;
  let failures = 0;
  let blockedUntil = 0;
  const views = new Map<string, { at: number; view: LockView | null }>();

  function readState(): LockState {
    if (cachedState) return cachedState;
    const raw = dependencies.readState();
    // 읽지 못한 잠금을 "잠금 없음"으로 보면 모두 열린다. 깨진 값은 그대로 오류로 알린다.
    const parsed = raw ? JSON.parse(raw) as Partial<LockState> : {};
    cachedState = {
      passwordHash: parsed.passwordHash ?? null,
      locks: parsed.locks ?? [],
      grants: parsed.grants ?? {},
    };
    return cachedState;
  }

  function writeState(next: LockState): void {
    dependencies.writeState(JSON.stringify(next));
    cachedState = next;
    views.clear();
    dependencies.announceChange();
  }

  const isGranted = (state: LockState, deviceId: string | null, key: string) => (
    Boolean(deviceId && state.grants[deviceId]?.includes(key))
  );

  /** 프로젝트를 막고 있는 잠금. 자기 잠금이 그룹 잠금보다 먼저다. */
  function createLockKeyResolver(state: LockState, projects: ProjectRow[], assignments: Record<string, string>) {
    const ownKey = (project: ProjectRow): string | null => {
      const projectKey = `project:${project.project_id}`;
      if (state.locks.includes(projectKey)) return projectKey;
      const groupKey = `group:${assignments[project.project_id] ?? ''}`;
      return state.locks.includes(groupKey) ? groupKey : null;
    };
    // 워크트리는 `<저장소>-worktrees/` 아래에 따로 등록된다. 같은 코드이므로 원래 프로젝트를 따른다.
    const worktreeRoots = projects
      .map((project) => ({ root: `${normalize(project.project_path)}-worktrees`, key: ownKey(project) }))
      .filter((entry) => entry.key);
    return (project: ProjectRow): string | null => ownKey(project)
      ?? worktreeRoots.find((entry) => isInside(normalize(project.project_path), entry.root))?.key
      ?? null;
  }

  function lockedProjects(state: LockState, deviceId: string | null, assignments: Record<string, string>) {
    const projects = dependencies.listProjects();
    const lockKeyOf = createLockKeyResolver(state, projects, assignments);
    const locked = projects.flatMap((project) => {
      const key = lockKeyOf(project);
      return key !== null && !isGranted(state, deviceId, key) ? [{ ...project, key }] : [];
    });
    return { projects, locked };
  }

  function buildView(deviceId: string | null): LockView | null {
    const state = readState();
    if (state.locks.every((key) => isGranted(state, deviceId, key))) return null;
    const { projects, locked } = lockedProjects(state, deviceId, dependencies.readGroupAssignments());
    if (locked.length === 0) return null;

    const lockKeys = new Map(locked.map((project) => [project.project_id, project.key]));
    const projectPaths = new Map(projects.map((project) => [project.project_id, project.project_path]));
    // 안쪽에 따로 등록한 프로젝트는 바깥 프로젝트의 잠금을 따르지 않는다. 가장 깊은 주인을 먼저 찾는다.
    const roots = projects
      .map((project) => ({ root: normalize(project.project_path), isLocked: lockKeys.has(project.project_id) }))
      .sort((left, right) => right.root.length - left.root.length);
    const conversationPaths = new Map<string, string | null>();

    const isPathLocked = (targetPath: string) => {
      const target = normalize(targetPath);
      return roots.find((entry) => isInside(target, entry.root))?.isLocked ?? false;
    };
    const resolvePath = (id: string) => {
      const projectPath = projectPaths.get(id);
      if (projectPath) return projectPath;
      // 요청의 아무 글자나 들어온다. id 모양이 아니면 데이터베이스까지 가지 않는다.
      if (!/^[\w:.-]{8,128}$/.test(id)) return null;
      if (!conversationPaths.has(id)) conversationPaths.set(id, dependencies.findConversationPath(id));
      return conversationPaths.get(id) ?? null;
    };
    return {
      lockKeys,
      isPathLocked,
      resolvePath,
      isIdLocked: (id) => {
        if (lockKeys.has(id)) return true;
        const conversationPath = projectPaths.has(id) ? null : resolvePath(id);
        return conversationPath ? isPathLocked(conversationPath) : false;
      },
      excludableFolders: locked
        .filter((project) => {
          const root = normalize(project.project_path);
          return !roots.some((entry) => !entry.isLocked && isInside(entry.root, root));
        })
        .map((project) => project.project_path),
    };
  }

  async function assertPassword(password: unknown): Promise<void> {
    const { passwordHash } = readState();
    if (!passwordHash) throw fail('잠금 비밀번호를 먼저 정해 주세요', 'LOCK_PASSWORD_REQUIRED');
    const wait = blockedUntil - dependencies.now();
    if (wait > 0) {
      throw fail(`여러 번 틀렸습니다. ${Math.ceil(wait / 1000)}초 뒤에 다시 해 주세요`, 'LOCK_TOO_MANY_ATTEMPTS', 429);
    }
    if (typeof password === 'string' && await dependencies.comparePassword(password, passwordHash)) {
      failures = 0;
      return;
    }
    failures += 1;
    if (failures >= MAX_FAILURES) {
      failures = 0;
      blockedUntil = dependencies.now() + FAILURE_WAIT_MS;
    }
    throw fail('잠금 비밀번호가 맞지 않습니다', 'LOCK_PASSWORD_WRONG', 403);
  }

  function readKey(value: unknown): string {
    if (typeof value !== 'string' || !/^(?:project|group):[\w-]{1,100}$/.test(value)) {
      throw fail('잠글 대상이 올바르지 않습니다', 'INVALID_LOCK_KEY');
    }
    return value;
  }

  function withoutGrant(state: LockState, key: string, deviceId?: string): LockState['grants'] {
    return Object.fromEntries(Object.entries(state.grants)
      .map(([device, keys]) => [device, !deviceId || device === deviceId ? keys.filter((entry) => entry !== key) : keys] as const)
      .filter(([, keys]) => keys.length > 0));
  }

  return {
    /** 닫혀 있는 것이 없으면 null. 잠금을 안 쓰는 사람의 요청은 여기서 바로 끝난다. */
    getView(deviceId: string | null): LockView | null {
      if (readState().locks.length === 0) return null;
      const cacheKey = deviceId ?? '';
      const cached = views.get(cacheKey);
      const now = dependencies.now();
      if (cached && now - cached.at < VIEW_TTL_MS) return cached.view;
      // 쿠키 없는 요청이 쌓여도 캐시가 끝없이 커지지 않게 한다.
      if (views.size > 100) views.clear();
      const view = buildView(deviceId);
      views.set(cacheKey, { at: now, view });
      return view;
    },

    /** 잠긴 그룹에서 프로젝트를 빼거나 그룹을 지우면 비밀번호 없이 열린다. 그런 변경인지 본다. */
    wouldExpose(deviceId: string | null, nextAssignments: Record<string, string>): boolean {
      const state = readState();
      if (state.locks.length === 0) return false;
      const before = lockedProjects(state, deviceId, dependencies.readGroupAssignments()).locked;
      const after = new Set(lockedProjects(state, deviceId, nextAssignments).locked.map((project) => project.project_id));
      return before.some((project) => !after.has(project.project_id));
    },

    describe(deviceId: string | null) {
      const state = readState();
      return {
        hasPassword: state.passwordHash !== null,
        locks: state.locks.map((key) => ({ key, isUnlocked: isGranted(state, deviceId, key) })),
      };
    },

    async setPassword(currentPassword: unknown, nextPassword: unknown): Promise<void> {
      if (readState().passwordHash) await assertPassword(currentPassword);
      if (typeof nextPassword !== 'string' || nextPassword.length < MIN_PASSWORD_LENGTH) {
        throw fail(`잠금 비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다`, 'LOCK_PASSWORD_TOO_SHORT');
      }
      if (await dependencies.isAccountPassword(nextPassword)) {
        throw fail('로그인 비밀번호와 다른 비밀번호로 정해 주세요', 'LOCK_PASSWORD_SAME_AS_ACCOUNT');
      }
      const passwordHash = await dependencies.hashPassword(nextPassword);
      // 비밀번호를 바꾸는 까닭은 대개 남이 알게 됐을 때다. 이미 풀어 둔 브라우저도 다시 잠근다.
      writeState({ ...readState(), passwordHash, grants: {} });
    },

    lock(keyInput: unknown): void {
      const key = readKey(keyInput);
      const state = readState();
      if (!state.passwordHash) throw fail('잠금 비밀번호를 먼저 정해 주세요', 'LOCK_PASSWORD_REQUIRED');
      if (state.locks.includes(key)) return;
      writeState({ ...state, locks: [...state.locks, key], grants: withoutGrant(state, key) });
    },

    async unlock(deviceId: string, keyInput: unknown, password: unknown): Promise<void> {
      const key = readKey(keyInput);
      await assertPassword(password);
      const state = readState();
      if (!state.locks.includes(key) || isGranted(state, deviceId, key)) return;
      writeState({ ...state, grants: { ...state.grants, [deviceId]: [...(state.grants[deviceId] ?? []), key] } });
    },

    /** 이 브라우저에서만 다시 잠근다. */
    relock(deviceId: string | null, keyInput: unknown): void {
      const key = readKey(keyInput);
      const state = readState();
      if (deviceId && isGranted(state, deviceId, key)) {
        writeState({ ...state, grants: withoutGrant(state, key, deviceId) });
      }
    },

    /** 잠금을 없앤다. 푼 브라우저에서만 할 수 있다. */
    removeLock(deviceId: string | null, keyInput: unknown): void {
      const key = readKey(keyInput);
      const state = readState();
      if (!state.locks.includes(key)) return;
      if (!isGranted(state, deviceId, key)) throw fail('먼저 잠금을 풀어 주세요', 'PROJECT_LOCKED', 423);
      writeState({ ...state, locks: state.locks.filter((entry) => entry !== key), grants: withoutGrant(state, key) });
    },
  };
}
