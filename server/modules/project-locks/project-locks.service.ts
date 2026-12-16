import path from 'node:path';

import { AppError } from '@/shared/utils.js';

type LockState = {
  /** `project:<id>`·`session:<id>`·`group:<id>` → 그 잠금만의 비밀번호 해시. */
  locks: Record<string, string>;
  /** 브라우저(쿠키 해시)마다 푼 잠금. 다시 잠그기 전까지 남는다. */
  grants: Record<string, string[]>;
};

/** 대화나 룸 하나. `lockKeys` 는 그것을 닫을 수 있는 대화 잠금이다 — 룸 참가자는 방장 대화의 잠금도 따른다. */
type Conversation = { path: string | null; lockKeys: string[] };

type ProjectRow = { project_id: string; project_path: string };

type ProjectLocksDependencies = {
  readState(): string | null;
  writeState(value: string): void;
  /** 보관한 것까지 모두. 보관함으로 옮긴다고 잠금이 풀리면 안 된다. */
  listProjects(): ProjectRow[];
  /** projectId → 사이드바 그룹 id. */
  readGroupAssignments(): Record<string, string>;
  /** 세션이나 룸 id 가 가리키는 대화. 모르는 id 면 null. */
  findConversation(id: string): Conversation | null;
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
  /** 이 대화를 닫고 있는 대화 잠금. 프로젝트 잠금은 세지 않는다. */
  sessionLockKey(id: string): string | null;
  /** 이 프로젝트에 지금 닫힌 대화가 있는지. 프로젝트를 지우면 함께 사라지므로 막는 데 쓴다. */
  holdsLockedSession(projectId: string): boolean;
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

/** 저장된 글을 읽는다. 예전에는 잠금 이름의 목록과 비밀번호 하나를 두었으므로, 그 비밀번호를 각 잠금에 나눠 준다. */
function parseState(raw: string | null): LockState {
  const parsed = raw ? JSON.parse(raw) as { passwordHash?: string | null; locks?: string[] | Record<string, string>; grants?: LockState['grants'] } : {};
  const locks = Array.isArray(parsed.locks)
    ? Object.fromEntries(parsed.locks.map((key) => [key, parsed.passwordHash ?? '']))
    : parsed.locks ?? {};
  return { locks, grants: parsed.grants ?? {} };
}

/**
 * 프로젝트·대화·사이드바 그룹의 잠금과 브라우저마다 푼 기록을 다룬다.
 *
 * 잠금마다 비밀번호가 다르다. 한 서버를 여럿이 나눠 쓸 때 각자 자기 것을 잠그기 위해서다.
 * 화면에는 잠금을 없애는 길이 없다. 서버 컴퓨터의 `./ac.sh unlock` 만 없앨 수 있다.
 */
export function createProjectLocksService(dependencies: ProjectLocksDependencies) {
  let cachedRaw: string | null = null;
  let cachedState: LockState = { locks: {}, grants: {} };
  let hasRead = false;
  const attempts = new Map<string, { failures: number; blockedUntil: number }>();
  const views = new Map<string, { at: number; view: LockView | null }>();

  function readState(): LockState {
    const raw = dependencies.readState();
    // 저장소를 잠깐 못 읽어도 빈 값이 온다. 알던 잠금이 있으면 그것을 믿는다.
    if (hasRead && (raw === cachedRaw || raw === null)) return cachedState;
    // 읽지 못한 잠금을 "잠금 없음"으로 보면 모두 열린다. 깨진 값은 그대로 오류로 알린다.
    cachedState = parseState(raw);
    cachedRaw = raw;
    views.clear();
    // `./ac.sh unlock` 은 서버를 거치지 않고 저장된 값을 바꾼다. 열려 있는 화면에 알린다.
    if (hasRead) dependencies.announceChange();
    hasRead = true;
    return cachedState;
  }

  function writeState(next: LockState): void {
    cachedRaw = JSON.stringify(next);
    cachedState = next;
    dependencies.writeState(cachedRaw);
    views.clear();
    dependencies.announceChange();
  }

  const isLocked = (state: LockState, key: string) => Object.hasOwn(state.locks, key);
  const isGranted = (state: LockState, deviceId: string | null, key: string) => (
    Boolean(deviceId && state.grants[deviceId]?.includes(key))
  );

  /** 프로젝트를 막고 있는 잠금. 자기 잠금이 그룹 잠금보다 먼저다. */
  function createLockKeyResolver(state: LockState, projects: ProjectRow[], assignments: Record<string, string>) {
    const ownKey = (project: ProjectRow): string | null => {
      const projectKey = `project:${project.project_id}`;
      if (isLocked(state, projectKey)) return projectKey;
      const groupKey = `group:${assignments[project.project_id] ?? ''}`;
      return isLocked(state, groupKey) ? groupKey : null;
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
    const closedKeys = new Set(Object.keys(state.locks).filter((key) => !isGranted(state, deviceId, key)));
    if (closedKeys.size === 0) return null;
    const { projects, locked } = lockedProjects(state, deviceId, dependencies.readGroupAssignments());
    const closedSessionKeys = [...closedKeys].filter((key) => key.startsWith('session:'));
    if (locked.length === 0 && closedSessionKeys.length === 0) return null;

    const lockKeys = new Map(locked.map((project) => [project.project_id, project.key]));
    const projectPaths = new Map(projects.map((project) => [project.project_id, project.project_path]));
    // 안쪽에 따로 등록한 프로젝트는 바깥 프로젝트의 잠금을 따르지 않는다. 가장 깊은 주인을 먼저 찾는다.
    const roots = projects
      .map((project) => ({ root: normalize(project.project_path), isLocked: lockKeys.has(project.project_id) }))
      .sort((left, right) => right.root.length - left.root.length);
    const conversations = new Map<string, Conversation | null>();

    const isPathLocked = (targetPath: string) => {
      const target = normalize(targetPath);
      return roots.find((entry) => isInside(target, entry.root))?.isLocked ?? false;
    };
    const findConversation = (id: string) => {
      // 요청의 아무 글자나 들어온다. id 모양이 아니면 데이터베이스까지 가지 않는다.
      if (projectPaths.has(id) || !/^[\w:.-]{8,128}$/.test(id)) return null;
      if (!conversations.has(id)) conversations.set(id, dependencies.findConversation(id));
      return conversations.get(id) ?? null;
    };
    const sessionLockKey = (id: string) => (
      closedSessionKeys.length > 0 ? findConversation(id)?.lockKeys.find((key) => closedKeys.has(key)) ?? null : null
    );
    return {
      lockKeys,
      isPathLocked,
      sessionLockKey,
      resolvePath: (id) => projectPaths.get(id) ?? findConversation(id)?.path ?? null,
      isIdLocked: (id) => {
        if (lockKeys.has(id) || sessionLockKey(id)) return true;
        const conversationPath = findConversation(id)?.path;
        return conversationPath ? isPathLocked(conversationPath) : false;
      },
      holdsLockedSession: (projectId) => {
        const root = projectPaths.get(projectId);
        return root !== undefined && closedSessionKeys.some((key) => {
          const sessionPath = findConversation(key.slice('session:'.length))?.path;
          return Boolean(sessionPath) && normalize(sessionPath as string) === normalize(root);
        });
      },
      excludableFolders: locked
        .filter((project) => {
          const root = normalize(project.project_path);
          return !roots.some((entry) => !entry.isLocked && isInside(entry.root, root));
        })
        .map((project) => project.project_path),
    };
  }

  async function assertPassword(key: string, password: unknown): Promise<void> {
    const passwordHash = readState().locks[key];
    if (passwordHash === undefined) throw fail('잠겨 있지 않습니다', 'LOCK_NOT_FOUND', 404);
    // 잠금마다 따로 센다. 남의 잠금을 틀린 사람 때문에 내 것까지 막히지 않게 한다.
    const attempt = attempts.get(key) ?? { failures: 0, blockedUntil: 0 };
    const wait = attempt.blockedUntil - dependencies.now();
    if (wait > 0) {
      throw fail(`여러 번 틀렸습니다. ${Math.ceil(wait / 1000)}초 뒤에 다시 해 주세요`, 'LOCK_TOO_MANY_ATTEMPTS', 429);
    }
    if (typeof password === 'string' && await dependencies.comparePassword(password, passwordHash)) {
      attempts.delete(key);
      return;
    }
    // 비교하는 동안 들어온 다른 요청도 같이 세도록 저장된 것을 다시 읽는다.
    const failures = (attempts.get(key)?.failures ?? 0) + 1;
    attempts.set(key, failures >= MAX_FAILURES
      ? { failures: 0, blockedUntil: dependencies.now() + FAILURE_WAIT_MS }
      : { failures, blockedUntil: 0 });
    throw fail('잠금 비밀번호가 맞지 않습니다', 'LOCK_PASSWORD_WRONG', 403);
  }

  async function hashNewPassword(password: unknown): Promise<string> {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      throw fail(`잠금 비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다`, 'LOCK_PASSWORD_TOO_SHORT');
    }
    // 로그인 비밀번호는 같이 쓰는 사람이 모두 안다.
    if (await dependencies.isAccountPassword(password)) {
      throw fail('로그인 비밀번호와 다른 비밀번호로 정해 주세요', 'LOCK_PASSWORD_SAME_AS_ACCOUNT');
    }
    return dependencies.hashPassword(password);
  }

  function readKey(value: unknown): string {
    if (typeof value !== 'string' || !/^(?:project|session|group):[\w-]{1,100}$/.test(value)) {
      throw fail('잠글 대상이 올바르지 않습니다', 'INVALID_LOCK_KEY');
    }
    return value;
  }

  function withoutGrant(state: LockState, key: string, deviceId?: string): LockState['grants'] {
    return Object.fromEntries(Object.entries(state.grants)
      .map(([device, keys]) => [device, !deviceId || device === deviceId ? keys.filter((entry) => entry !== key) : keys] as const)
      .filter(([, keys]) => keys.length > 0));
  }

  /** 이 브라우저에서는 풀린 것으로, 나머지에서는 잠긴 것으로 둔다. */
  function grantOnly(state: LockState, key: string, deviceId: string): LockState['grants'] {
    const grants = withoutGrant(state, key);
    return { ...grants, [deviceId]: [...(grants[deviceId] ?? []), key] };
  }

  return {
    /** 닫혀 있는 것이 없으면 null. 잠금을 안 쓰는 사람의 요청은 여기서 바로 끝난다. */
    getView(deviceId: string | null): LockView | null {
      if (Object.keys(readState().locks).length === 0) return null;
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
      if (Object.keys(state.locks).length === 0) return false;
      const before = lockedProjects(state, deviceId, dependencies.readGroupAssignments()).locked;
      const after = new Set(lockedProjects(state, deviceId, nextAssignments).locked.map((project) => project.project_id));
      return before.some((project) => !after.has(project.project_id));
    },

    describe(deviceId: string | null) {
      const state = readState();
      return {
        locks: Object.keys(state.locks).map((key) => ({ key, isUnlocked: isGranted(state, deviceId, key) })),
      };
    },

    /** 비밀번호를 정해 잠근다. 잠근 사람이 쓰던 화면은 그대로 두고 다른 브라우저만 막는다. */
    async lock(deviceId: string, keyInput: unknown, password: unknown): Promise<void> {
      const key = readKey(keyInput);
      const id = key.slice(key.indexOf(':') + 1);
      const passwordHash = await hashNewPassword(password);
      const state = readState();
      // 남이 잠근 것에 다른 비밀번호를 덧씌우면 주인이 못 들어간다.
      if (isLocked(state, key)) throw fail('이미 잠겨 있습니다', 'LOCK_EXISTS', 409);
      if (buildView(deviceId)?.isIdLocked(id)) throw fail('먼저 잠금을 풀어 주세요', 'PROJECT_LOCKED', 423);
      // 다른 이름(CLI 가 붙인 id)으로 잠그면 아무것도 막지 못하는 잠금이 된다.
      if (key.startsWith('session:') && !dependencies.findConversation(id)?.lockKeys.includes(key)) {
        throw fail('잠글 대화를 찾지 못했습니다', 'INVALID_LOCK_KEY', 404);
      }
      writeState({ locks: { ...state.locks, [key]: passwordHash }, grants: grantOnly(state, key, deviceId) });
    },

    async setPassword(deviceId: string, keyInput: unknown, currentPassword: unknown, nextPassword: unknown): Promise<void> {
      const key = readKey(keyInput);
      await assertPassword(key, currentPassword);
      const passwordHash = await hashNewPassword(nextPassword);
      const state = readState();
      if (!isLocked(state, key)) return;
      // 비밀번호를 바꾸는 까닭은 대개 남이 알게 됐을 때다. 이미 풀어 둔 다른 브라우저는 다시 잠근다.
      writeState({ locks: { ...state.locks, [key]: passwordHash }, grants: grantOnly(state, key, deviceId) });
    },

    async unlock(deviceId: string, keyInput: unknown, password: unknown): Promise<void> {
      const key = readKey(keyInput);
      await assertPassword(key, password);
      const state = readState();
      if (!isLocked(state, key) || isGranted(state, deviceId, key)) return;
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
  };
}
