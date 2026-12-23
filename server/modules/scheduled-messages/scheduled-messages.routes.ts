import express from 'express';
import type { Request, Response } from 'express';

import { wakeScheduledMessageDispatcher } from '@/modules/scheduled-messages/services/scheduled-message-dispatcher.service.js';
import { scheduledMessagesService } from '@/modules/scheduled-messages/services/scheduled-messages.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

type AuthenticatedRequest = Request & { user?: { id?: number | string } };

function readUserId(request: Request): number {
  const userId = Number((request as AuthenticatedRequest).user?.id);
  if (!Number.isInteger(userId)) {
    throw new AppError('Authenticated user is required.', {
      code: 'USER_REQUIRED',
      statusCode: 401,
    });
  }
  return userId;
}

function readString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(`${field} is required.`, {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }
  return value;
}

const router = express.Router();

router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
    const userId = readUserId(req);
    res.json(createApiSuccessResponse(
      sessionId
        ? scheduledMessagesService.listForSession(userId, sessionId)
        : scheduledMessagesService.listPending(userId),
    ));
  }),
);

// 신호를 보낼 수 있는 대화 목록. 룸 참가자는 빠지고, 룸은 방장(룸이 된 대화)으로 나온다.
router.get(
  '/targets',
  asyncHandler(async (req: Request, res: Response) => {
    readUserId(req);
    res.json(createApiSuccessResponse(scheduledMessagesService.listSignalTargets()));
  }),
);

router.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = scheduledMessagesService.schedule({
      userId: readUserId(req),
      sessionId: readString(body.sessionId, 'sessionId'),
      content: readString(body.content, 'content'),
      options: body.options,
      scheduledFor: readString(body.scheduledFor, 'scheduledFor'),
      fromSessionId: typeof body.fromSessionId === 'string' ? body.fromSessionId : undefined,
    });
    if (new Date(result.scheduledFor).getTime() <= Date.now()) {
      // 지금 보내라는 것이다. 다음 확인까지 기다리지 않는다.
      wakeScheduledMessageDispatcher();
    }
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

// 잘못 보낸 글을 첨부째 다른 대화로 옮긴다. 글 없이 첨부만 있어도 된다.
router.post(
  '/forward',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = scheduledMessagesService.forward({
      userId: readUserId(req),
      sessionId: readString(body.sessionId, 'sessionId'),
      content: typeof body.content === 'string' ? body.content : '',
      attachments: body.attachments,
      permissionMode: typeof body.permissionMode === 'string' ? body.permissionMode : undefined,
    });
    wakeScheduledMessageDispatcher();
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

router.delete(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    scheduledMessagesService.cancel(readUserId(req), readString(req.params.id, 'id'));
    res.json(createApiSuccessResponse({ cancelled: true }));
  }),
);

export default router;
