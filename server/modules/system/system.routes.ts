import express from 'express';

import { AppError } from '@/shared/utils.js';

import type { createAgentSdkUpdateService } from './agent-sdk-update.service.js';
import type { createServerRestartService } from './server-restart.service.js';
import type { createSystemUpdateService } from './system.service.js';
import type { createUpdateStatusService } from './update-status.service.js';

/** 본문의 `names` 를 패키지 이름 목록으로 읽는다. 실제로 있는 이름인지는 서비스가 본다. */
function readPackageNames(body: unknown): string[] {
  const names = (body as { names?: unknown } | undefined)?.names;
  if (!Array.isArray(names) || names.length === 0 || !names.every((name) => typeof name === 'string')) {
    throw new AppError('names 에 패키지 이름 목록이 필요합니다', { code: 'INVALID_PACKAGE_NAMES', statusCode: 400 });
  }
  return names;
}

/** Creates thin system routes that delegate update execution to the service. */
export function createSystemRouter(
  systemUpdateService: ReturnType<typeof createSystemUpdateService>,
  agentSdkUpdateService: ReturnType<typeof createAgentSdkUpdateService>,
  serverRestartService: ReturnType<typeof createServerRestartService>,
  updateStatusService: ReturnType<typeof createUpdateStatusService>,
): express.Router {
  const router = express.Router();

  // `?refresh=1` 이면 저장소를 다시 받아 본다. 아니면 최근 결과를 쓴다.
  router.get('/update-status', async (request, response, next) => {
    try {
      response.json(await updateStatusService.readStatus({ refresh: request.query.refresh === '1' }));
    } catch (error) {
      next(error);
    }
  });

  router.post('/update', async (_request, response, next) => {
    try {
      const result = await systemUpdateService.updateSystem();
      response.status(result.success ? 200 : 500).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/agent-sdk/update', async (request, response, next) => {
    try {
      await agentSdkUpdateService.startUpdate(readPackageNames(request.body));
      response.status(202).json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  router.post('/agent-sdk/skip', async (request, response, next) => {
    try {
      await agentSdkUpdateService.skipVersions(readPackageNames(request.body));
      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  router.post('/restart', (_request, response, next) => {
    try {
      serverRestartService.restart();
      response.status(202).json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
