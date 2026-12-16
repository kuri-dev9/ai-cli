import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import type { NextFunction, Request, Response } from 'express';

import { AppError } from '@/shared/utils.js';

import type { createProjectLocksService, LockView } from './project-locks.service.js';

const DEVICE_COOKIE = 'ai_cli_device';
const DEVICE_COOKIE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;

/** 자기 토큰으로 인증하거나 프로젝트와 상관없는 길. 사람이 연 화면이 아니라서 잠금을 묻지 않는다. */
const OPEN_ROUTES = ['/auth', '/project-locks', '/agent-signals', '/browser-use-mcp', '/agent'];
/** 사람이 쓴 글. `/` 로 시작해도 경로가 아니다. */
const TEXT_KEYS = new Set(['content', 'text', 'message', 'prompt', 'answer', 'title', 'description', 'summary', 'body', 'q']);
const ID_KEYS = ['projectId', 'project_id', 'sessionId', 'session_id', 'hostSessionId', 'host_session_id', 'appSessionId', 'roomId', 'room_id', 'id'];
const PATH_KEYS = ['projectPath', 'project_path', 'fullPath', 'cwd'];

type LocksService = Pick<ReturnType<typeof createProjectLocksService>, 'getView' | 'wouldExpose'>;
type Entry = { key: string; value: string };
type Socket = {
  send(data: unknown, ...rest: unknown[]): void;
  emit(event: string | symbol, ...args: unknown[]): boolean;
  close(): void;
  on(event: 'close', listener: () => void): unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);
const isUnder = (route: string, prefix: string) => route === prefix || route.startsWith(`${prefix}/`);
const lockedError = () => new AppError('잠겨 있습니다. 잠금을 먼저 풀어 주세요', { code: 'PROJECT_LOCKED', statusCode: 423 });

/** 요청에 쿠키가 있으면 저장된 잠금 기록과 견줄 해시. 쿠키 값 자체는 어디에도 남기지 않는다. */
export function readDeviceId(cookieHeader: string | undefined): string | null {
  const token = cookieHeader?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${DEVICE_COOKIE}=`))?.slice(DEVICE_COOKIE.length + 1);
  return token ? crypto.createHash('sha256').update(token).digest('hex') : null;
}

/** 이 브라우저를 알아볼 쿠키를 준다. 화면 코드가 읽을 수 없고, 소켓과 파일 주소에도 저절로 실린다. */
export function ensureDeviceId(req: Request, res: Response): string {
  const existing = readDeviceId(req.headers.cookie);
  if (existing) return existing;
  const token = crypto.randomBytes(32).toString('base64url');
  res.cookie(DEVICE_COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: DEVICE_COOKIE_MAX_AGE_MS,
  });
  return readDeviceId(`${DEVICE_COOKIE}=${token}`) as string;
}

/** 요청에 실린 짧은 글자들을 모은다. 파일 내용이나 대화 글은 길거나 이름으로 걸러진다. */
function collectEntries(value: unknown, key = '', depth = 0, entries: Entry[] = []): Entry[] {
  if (typeof value === 'string') {
    if (value && value.length <= 1024 && !TEXT_KEYS.has(key)) entries.push({ key, value });
  } else if (value && typeof value === 'object' && depth < 5 && entries.length < 2000) {
    for (const [childKey, child] of Object.entries(value)) {
      collectEntries(child, Array.isArray(value) ? key : childKey, depth + 1, entries);
    }
  }
  return entries;
}

function readAbsolutePath(value: string): string | null {
  if (value === '~' || value.startsWith('~/')) return path.join(os.homedir(), value.slice(1));
  return path.isAbsolute(value) ? value : null;
}

function touchesLocked(entries: Entry[], view: LockView): boolean {
  const roots: string[] = [];
  for (const { value } of entries) {
    const absolute = readAbsolutePath(value);
    if (absolute ? view.isPathLocked(absolute) : view.isIdLocked(value)) return true;
    const root = absolute ? null : view.resolvePath(value);
    if (root) roots.push(root);
  }
  // 바깥 프로젝트의 상대 경로로 안쪽의 잠긴 프로젝트를 여는 것도 막는다.
  return roots.some((root) => entries.some(({ key, value }) => (
    /path|file|folder|dir/i.test(key) && !readAbsolutePath(value) && view.isPathLocked(path.resolve(root, value))
  )));
}

function isLockedItem(item: unknown, view: LockView): boolean {
  if (!isRecord(item)) return false;
  return ID_KEYS.some((key) => typeof item[key] === 'string' && view.isIdLocked(item[key]))
    || PATH_KEYS.some((key) => typeof item[key] === 'string' && path.isAbsolute(item[key]) && view.isPathLocked(item[key]))
    || (isRecord(item.project) && isLockedItem(item.project, view));
}

/** 목록에서 잠긴 프로젝트의 항목을 뺀다. 바뀐 데가 없으면 받은 값을 그대로 돌려준다. */
function pruneLocked(value: unknown, view: LockView, depth = 0): unknown {
  if (depth > 5) return value;
  if (Array.isArray(value)) {
    const kept = value.filter((item) => !isLockedItem(item, view));
    const next = kept.map((item) => pruneLocked(item, view, depth + 1));
    return next.length === value.length && next.every((item, index) => item === value[index]) ? value : next;
  }
  // Date 같은 객체는 펼치면 값이 사라진다.
  if (!isRecord(value) || Object.getPrototypeOf(value) !== Object.prototype) return value;
  let next = value;
  for (const [key, child] of Object.entries(value)) {
    const pruned = pruneLocked(child, view, depth + 1);
    if (pruned !== child) next = { ...next, [key]: pruned };
  }
  return next;
}

/** 프로젝트가 가진 대화 목록에도 잠긴 대화의 이름은 남긴다. 어느 잠금을 풀면 되는지 함께 준다. */
function maskSessions(project: unknown, view: LockView): unknown {
  if (!isRecord(project) || !Array.isArray(project.sessions)) return project;
  return {
    ...project,
    sessions: project.sessions.map((session) => {
      const lockKey = isRecord(session) && typeof session.id === 'string' ? view.sessionLockKey(session.id) : null;
      return lockKey && isRecord(session)
        ? { id: session.id, provider: session.provider, summary: session.summary, lastActivity: session.lastActivity, lockKey }
        : session;
    }),
  };
}

/** 프로젝트 목록에는 이름만 남긴다. 어디를 눌러 풀지 보여야 하기 때문이다. */
function maskProjects(value: unknown, view: LockView): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((project) => (
    isRecord(project) && typeof project.projectId === 'string' && view.lockKeys.has(project.projectId)
      ? {
        projectId: project.projectId,
        path: project.path,
        fullPath: project.fullPath,
        displayName: project.displayName,
        isStarred: project.isStarred,
        lockKey: view.lockKeys.get(project.projectId),
        sessions: [],
        sessionMeta: { hasMore: false, total: 0 },
      }
      : maskSessions(project, view)
  ));
}

/** `event: …\ndata: {…}` 한 덩어리에서 잠긴 대화를 뺀다. 남길 것이 없으면 빈 글자다. */
function pruneSearchChunk(chunk: string, view: LockView): string {
  const match = /^(event: [^\n]*\ndata: )(.*)(\n\n)$/s.exec(chunk);
  if (!match) return chunk;
  const data = JSON.parse(match[2]) as Record<string, unknown>;
  if (isLockedItem(data.projectResult, view)) return '';
  return `${match[1]}${JSON.stringify(pruneLocked(data, view))}${match[3]}`;
}

/** 사이드바 그룹 설정에서 projectId → 그룹 id 만 읽는다. 없어진 그룹을 가리키는 것은 버린다. */
export function readGroupAssignments(preference: unknown): Record<string, string> {
  if (!isRecord(preference) || !Array.isArray(preference.groups) || !isRecord(preference.assignments)) return {};
  const groupIds = new Set(preference.groups.filter(isRecord).map((group) => group.id));
  return Object.fromEntries(Object.entries(preference.assignments)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && groupIds.has(entry[1])));
}

/**
 * 잠긴 프로젝트로 가는 길을 한곳에서 막는다.
 *
 * 프로젝트를 다루는 API가 여러 모듈에 흩어져 있어, 각 라우트를 고치는 대신 요청에 실린
 * id와 경로를 보고 판단한다. 새 API가 생겨도 따로 손대지 않아도 된다.
 */
export function createProjectLockGate(locks: LocksService) {
  const anonymousSockets = new Set<Socket>();

  return {
    guardRequest(req: Request, res: Response, next: NextFunction): void {
      if (req.path === '/auth/status') ensureDeviceId(req, res);
      if (OPEN_ROUTES.some((route) => isUnder(req.path, route))) return next();

      const deviceId = readDeviceId(req.headers.cookie);
      const view = locks.getView(deviceId);
      if (!view) return next();

      if (isUnder(req.path, '/user')) {
        const groups = isRecord(req.body) && 'projectGroups' in req.body ? req.body.projectGroups : undefined;
        if (req.method === 'PATCH' && groups !== undefined && locks.wouldExpose(deviceId, readGroupAssignments(groups))) {
          return next(lockedError());
        }
        // 설정에는 프로젝트 id 가 정상으로 실린다. 초안만 걸러 낸다.
        if (!isUnder(req.path, '/user/drafts')) return next();
        const json = res.json.bind(res);
        res.json = (body) => json(isRecord(body) && Array.isArray(body.drafts)
          ? { ...body, drafts: body.drafts.filter((draft) => !(
            isRecord(draft) && typeof draft.scope === 'string' && view.isIdLocked(draft.scope.replace(/^project:/, ''))
          )) }
          : body);
        return next();
      }

      const segments = req.path.split('/').filter(Boolean).map((segment) => {
        try { return decodeURIComponent(segment); } catch { return segment; }
      });
      const entries = [
        ...segments.map((value) => ({ key: '', value })),
        ...collectEntries(req.query),
        ...collectEntries(req.body),
      ];
      if (touchesLocked(entries, view)) return next(lockedError());
      if (req.method === 'DELETE' && segments[0] === 'projects' && view.holdsLockedSession(segments[1] ?? '')) {
        return next(new AppError('잠긴 대화가 있어 지울 수 없습니다', { code: 'PROJECT_HAS_LOCKED_SESSION', statusCode: 423 }));
      }

      if (req.path === '/providers/sessions/recent') {
        const exclude = ([] as unknown[]).concat(req.query.exclude ?? []).filter((item): item is string => typeof item === 'string');
        req.query.exclude = [...exclude, ...view.excludableFolders];
      }
      if (req.method === 'GET' && segments.length === 3 && segments[0] === 'projects' && segments[2] === 'sessions') {
        const json = res.json.bind(res);
        res.json = (body) => json(maskSessions(body, view));
      }
      // 대상 하나를 짚은 요청은 이미 확인했다. 긴 대화 기록을 다시 훑지 않는다.
      if (!segments.some((segment) => view.resolvePath(segment))) {
        const json = res.json.bind(res);
        const isProjectList = req.method === 'GET' && req.path.replace(/\/$/, '') === '/projects';
        res.json = (body) => json(isProjectList ? maskProjects(body, view) : pruneLocked(body, view));
      }
      if (req.path === '/providers/search/sessions') {
        const write = res.write.bind(res) as (chunk: unknown, ...rest: unknown[]) => boolean;
        res.write = ((chunk: unknown, ...rest: unknown[]) => {
          const kept = typeof chunk === 'string' ? pruneSearchChunk(chunk, view) : chunk;
          return kept === '' ? true : write(kept, ...rest);
        }) as typeof res.write;
      }
      next();
    },

    /** 소켓으로 오가는 글에서도 잠긴 대화와 터미널을 막는다. 연결한 뒤에 잠가도 바로 듣는다. */
    guardSocket(socket: Socket, cookieHeader: string | undefined): void {
      const deviceId = readDeviceId(cookieHeader);
      if (!deviceId) {
        anonymousSockets.add(socket);
        socket.on('close', () => anonymousSockets.delete(socket));
      }
      const send = socket.send.bind(socket);
      const emit = socket.emit.bind(socket);
      // 터미널은 처음 한 번만 폴더를 말하고 그 뒤로는 글자만 오간다.
      let shellPath: string | null = null;

      const isFrameLocked = (data: unknown, view: LockView) => {
        if (shellPath && view.isPathLocked(shellPath)) return true;
        if (typeof data !== 'string' || !data.startsWith('{')) return false;
        try { return isLockedItem(JSON.parse(data), view); } catch { return false; }
      };
      socket.send = (data, ...rest) => {
        const view = locks.getView(deviceId);
        if (view && isFrameLocked(data, view)) {
          const callback = rest.at(-1);
          if (typeof callback === 'function') callback();
          return;
        }
        send(data, ...rest);
      };
      socket.emit = (event, ...args) => {
        if (event !== 'message') return emit(event, ...args);
        let message: unknown;
        try { message = JSON.parse(String(args[0])); } catch { return emit(event, ...args); }
        if (isRecord(message) && message.type === 'init' && typeof message.projectPath === 'string') {
          shellPath = message.projectPath;
        }
        const view = locks.getView(deviceId);
        if (!view || !isRecord(message)) return emit(event, ...args);

        // 여러 대화를 한 번에 구독한다. 잠긴 것만 빼고 나머지는 그대로 넘긴다.
        const { sessions, ...rest } = message;
        if ((shellPath && view.isPathLocked(shellPath)) || touchesLocked(collectEntries(rest), view)) {
          const error = lockedError();
          send(JSON.stringify({ kind: 'protocol_error', type: 'error', code: error.code, error: error.message, message: error.message }));
          return true;
        }
        if (!Array.isArray(sessions)) return emit(event, ...args);
        const kept = sessions.filter((item) => !isLockedItem(item, view));
        return emit(event, kept.length === sessions.length ? args[0] : Buffer.from(JSON.stringify({ ...rest, sessions: kept })), ...args.slice(1));
      };
    },

    /** 쿠키를 받기 전에 붙은 소켓은 누구인지 몰라 풀린 뒤에도 막힌다. 끊으면 화면이 쿠키를 싣고 다시 붙는다. */
    dropAnonymousSockets(): void {
      for (const socket of anonymousSockets) socket.close();
    },
  };
}
