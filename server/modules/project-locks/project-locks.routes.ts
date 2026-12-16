import express from 'express';

import { ensureDeviceId, readDeviceId } from './project-lock-gate.service.js';
import type { createProjectLocksService } from './project-locks.service.js';

/** 잠금 상태를 읽고 걸고 푸는 라우트. 응답은 언제나 이 브라우저에서 본 새 상태다. */
export function createProjectLocksRouter(
  service: ReturnType<typeof createProjectLocksService>,
  onDeviceChanged: () => void,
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
  /** 이 브라우저에 쿠키가 있어야 하는 일. 끝나면 쿠키 없이 붙어 있던 소켓을 새로 붙게 한다. */
  const respondToDevice = (operation: (deviceId: string, body: Record<string, unknown>) => Promise<void>) =>
    respond(async (req, res) => {
      const deviceId = ensureDeviceId(req, res);
      await operation(deviceId, req.body ?? {});
      onDeviceChanged();
      return deviceId;
    });
  router.post('/lock', respondToDevice((deviceId, body) => service.lock(deviceId, body.key, body.password)));
  router.post('/unlock', respondToDevice((deviceId, body) => service.unlock(deviceId, body.key, body.password)));
  router.put('/password', respondToDevice((deviceId, body) => (
    service.setPassword(deviceId, body.key, body.currentPassword, body.newPassword)
  )));
  router.post('/relock', respond((req) => service.relock(readDeviceId(req.headers.cookie), req.body?.key)));
  return router;
}
