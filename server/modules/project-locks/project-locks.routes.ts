import express from 'express';

import { ensureDeviceId, readDeviceId } from './project-lock-gate.service.js';
import type { createProjectLocksService } from './project-locks.service.js';

/** 잠금 상태를 읽고 걸고 푸는 라우트. 응답은 언제나 이 브라우저에서 본 새 상태다. */
export function createProjectLocksRouter(
  service: ReturnType<typeof createProjectLocksService>,
  onUnlocked: () => void,
): express.Router {
  const router = express.Router();
  const respond = (operation: (req: express.Request, res: express.Response) => unknown) =>
    async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      try {
        const deviceId = await operation(req, res);
        res.json(service.describe(typeof deviceId === 'string' ? deviceId : readDeviceId(req.headers.cookie)));
      } catch (error) { next(error); }
    };

  router.get('/', respond((req, res) => ensureDeviceId(req, res)));
  router.put('/password', respond((req) => service.setPassword(req.body?.currentPassword, req.body?.newPassword)));
  router.post('/lock', respond((req) => service.lock(req.body?.key)));
  router.post('/unlock', respond(async (req, res) => {
    const deviceId = ensureDeviceId(req, res);
    await service.unlock(deviceId, req.body?.key, req.body?.password);
    onUnlocked();
    return deviceId;
  }));
  router.post('/relock', respond((req) => service.relock(readDeviceId(req.headers.cookie), req.body?.key)));
  router.post('/remove', respond((req) => service.removeLock(readDeviceId(req.headers.cookie), req.body?.key)));
  return router;
}
