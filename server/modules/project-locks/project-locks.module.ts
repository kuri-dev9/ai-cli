import { createRequire } from 'node:module';

import { appConfigDb, projectsDb, roomsDb, sessionsDb, userDb, userPreferencesDb } from '@/modules/database/index.js';
import { connectedClients, WS_OPEN_STATE } from '@/modules/websocket/index.js';

import { createProjectLockGate, readGroupAssignments } from './project-lock-gate.service.js';
import { createProjectLocksRouter } from './project-locks.routes.js';
import { createProjectLocksService } from './project-locks.service.js';

const bcrypt = createRequire(import.meta.url)('bcrypt') as {
  hash(password: string, saltRounds: number): Promise<string>;
  compare(password: string, passwordHash: string): Promise<boolean>;
};
const STATE_KEY = 'project_locks';

const locksService = createProjectLocksService({
  readState: () => appConfigDb.get(STATE_KEY),
  writeState: (value) => appConfigDb.set(STATE_KEY, value),
  listProjects: () => [...projectsDb.getProjectPaths(), ...projectsDb.getArchivedProjectPaths()],
  readGroupAssignments: () => {
    const user = userDb.getFirstUser();
    return user ? readGroupAssignments(userPreferencesDb.getPreferences(Number(user.id)).projectGroups) : {};
  },
  findConversation: (id) => {
    const session = sessionsDb.getSessionById(id) ?? sessionsDb.getSessionByProviderSessionId(id);
    if (session) {
      const membership = roomsDb.getParticipantBySession(session.session_id);
      const hostSessionId = membership ? roomsDb.getRoom(membership.room_id)?.host_session_id : undefined;
      const sessionIds = new Set([session.session_id, ...(hostSessionId ? [hostSessionId] : [])]);
      return { path: session.project_path, lockKeys: [...sessionIds].map((sessionId) => `session:${sessionId}`) };
    }
    const room = roomsDb.getRoom(id);
    return room ? { path: room.project_path, lockKeys: [`session:${room.host_session_id}`] } : null;
  },
  hashPassword: (password) => bcrypt.hash(password, 12),
  comparePassword: (password, passwordHash) => bcrypt.compare(password, passwordHash),
  isAccountPassword: async (password) => {
    const username = userDb.getFirstUser()?.username;
    const account = username ? userDb.getUserByUsername(username) : undefined;
    return account ? bcrypt.compare(password, account.password_hash) : false;
  },
  announceChange: () => {
    const payload = JSON.stringify({ kind: 'project_locks_changed', timestamp: new Date().toISOString() });
    connectedClients.forEach((client) => {
      if (client.readyState === WS_OPEN_STATE) client.send(payload);
    });
  },
  now: Date.now,
});

/** 서버 입구에서 요청과 소켓을 거르는 문. */
export const projectLockGate = createProjectLockGate(locksService);
/** 잠금 상태를 읽고 바꾸는 라우트. */
export const projectLocksRoutes = createProjectLocksRouter(locksService, projectLockGate.dropAnonymousSockets);
