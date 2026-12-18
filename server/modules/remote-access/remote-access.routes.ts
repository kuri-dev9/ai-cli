import express from 'express';
import type { Request } from 'express';

import { asyncHandler } from '@/shared/utils.js';
import { remoteAccessService } from '@/modules/remote-access/services/remote-access.service.js';
import type { RemoteAccessService } from '@/modules/remote-access/services/remote-access.service.js';

/** 서버를 띄울 때 넘긴 주소가 없을 때 쓰는, 요청이 들어온 이 서버의 주소. */
function readFallbackTarget(req: Request): string {
  const port = process.env.SERVER_PORT || String(req.socket.localPort ?? '');
  return `${req.protocol}://localhost:${port}`;
}

/** 설정의 "외부 연결" 화면이 쓰는 통로. */
export function createRemoteAccessRouter(service: RemoteAccessService = remoteAccessService) {
  const router = express.Router();

  router.get('/', (_req, res) => {
    res.json(service.getState());
  });

  router.post(
    '/start',
    asyncHandler(async (req, res) => {
      res.json(await service.enable(readFallbackTarget(req)));
    }),
  );

  router.post('/stop', (_req, res) => {
    res.json(service.disable());
  });

  router.put('/settings', (req, res) => {
    const body = (req.body ?? {}) as { notifyTelegram?: unknown };
    if (typeof body.notifyTelegram === 'boolean') {
      service.setNotifyTelegram(body.notifyTelegram);
    }
    res.json(service.getState());
  });

  router.post(
    '/test-notify',
    asyncHandler(async (_req, res) => {
      res.json({ sent: await service.sendTest() });
    }),
  );

  return router;
}

export default createRemoteAccessRouter();
