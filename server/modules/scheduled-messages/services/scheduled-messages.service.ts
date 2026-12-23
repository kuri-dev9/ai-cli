import { scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import type { ScheduledMessageRow } from '@/modules/database/index.js';
import { filterAttachmentsToUploadStore } from '@/modules/websocket/index.js';
import { AppError } from '@/shared/utils.js';
import { buildSignalContent, listSignalTargets } from '@/modules/scheduled-messages/services/session-signals.service.js';
import type { SignalOptions, SignalTarget } from '@/modules/scheduled-messages/services/session-signals.service.js';

/** How far ahead a message may be scheduled. Beyond this it is almost certainly a mistake. */
const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_CONTENT_LENGTH = 100_000;

export type ScheduledMessage = {
  id: string;
  sessionId: string;
  content: string;
  options: Record<string, unknown>;
  scheduledFor: string;
  status: ScheduledMessageRow['status'];
  failureReason: string | null;
  createdAt: string;
};

function readOptions(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    // A corrupt options blob must not stop the message from being sent.
    return {};
  }
}

export function toScheduledMessage(row: ScheduledMessageRow): ScheduledMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    content: row.content,
    options: readOptions(row.options),
    scheduledFor: row.scheduled_for,
    status: row.status,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
  };
}

export const scheduledMessagesService = {
  /**
   * Records a message to send to a session later.
   *
   * The time is taken as an absolute instant, so the schedule does not move if
   * the user changes time zone — or schedules from a phone and is on a laptop
   * when it fires.
   */
  schedule(input: {
    userId: number;
    sessionId: string;
    content: string;
    options?: unknown;
    scheduledFor: string;
    /** 다른 대화에서 이 대화로 보내는 것이면 보내는 대화. 신호로 건다. */
    fromSessionId?: string;
  }): ScheduledMessage {
    const content = input.content.trim();
    if (!content) {
      throw new AppError('A scheduled message needs some text.', {
        code: 'CONTENT_REQUIRED',
        statusCode: 400,
      });
    }
    if (content.length > MAX_CONTENT_LENGTH) {
      throw new AppError('That message is too long to schedule.', {
        code: 'CONTENT_TOO_LONG',
        statusCode: 400,
      });
    }

    const scheduledFor = new Date(input.scheduledFor);
    if (Number.isNaN(scheduledFor.getTime())) {
      throw new AppError('scheduledFor must be an ISO timestamp.', {
        code: 'INVALID_SCHEDULE_TIME',
        statusCode: 400,
      });
    }
    if (scheduledFor.getTime() - Date.now() > MAX_SCHEDULE_AHEAD_MS) {
      throw new AppError('That is too far in the future to schedule.', {
        code: 'SCHEDULE_TOO_FAR_AHEAD',
        statusCode: 400,
      });
    }

    if (!sessionsDb.getSessionById(input.sessionId)) {
      throw new AppError(`Session "${input.sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const fromSessionId = input.fromSessionId?.trim();
    if (fromSessionId && fromSessionId !== input.sessionId) {
      // 다른 대화로 보내는 신호. 받는 대화가 일하는 중이면 끊지 않고 뒤에 선다.
      if (!listSignalTargets().some((target) => target.sessionId === input.sessionId)) {
        throw new AppError('That conversation cannot receive signals. Room participants can only be reached through the room.', {
          code: 'SIGNAL_TARGET_NOT_ALLOWED',
          statusCode: 400,
        });
      }
      return toScheduledMessage(scheduledMessagesDb.create({
        userId: input.userId,
        sessionId: input.sessionId,
        content: buildSignalContent(fromSessionId, content, true, input.sessionId),
        options: { signal: { fromSessionId, hop: 1, byUser: true } satisfies SignalOptions },
        scheduledFor,
      }));
    }

    // 신호 표시는 서버만 붙인다. 화면에서 온 옵션에 실려 있으면 뗀다.
    const { signal: _signal, ...options } = (input.options && typeof input.options === 'object' && !Array.isArray(input.options))
      ? input.options as Record<string, unknown>
      : {};
    return toScheduledMessage(scheduledMessagesDb.create({
      userId: input.userId,
      sessionId: input.sessionId,
      content,
      options,
      scheduledFor,
    }));
  },

  /**
   * 엉뚱한 대화에 보낸 글을 첨부까지 그대로 다른 대화에 넣는다.
   *
   * 신호와 달리 "누가 보냈다" 는 머리말도 자동 회신도 없다. 사용자가 처음부터 그 대화에
   * 쓴 글과 같아야 하기 때문이다. 받는 대화가 일하는 중이면 끊지 않고 뒤에 선다.
   */
  forward(input: {
    userId: number;
    sessionId: string;
    content: string;
    attachments?: unknown;
    permissionMode?: string;
  }): ScheduledMessage {
    const requested = Array.isArray(input.attachments) ? input.attachments : [];
    const attachments = filterAttachmentsToUploadStore(requested);
    // 첨부가 빠진 채 보내면 받는 쪽은 무슨 그림인지 모르고 일한다. 조용히 버리지 않는다.
    if (attachments.length !== requested.length) {
      throw new AppError('Some attachments could not be forwarded.', {
        code: 'ATTACHMENT_NOT_FORWARDABLE',
        statusCode: 400,
      });
    }
    const content = input.content.trim();
    if (!content && attachments.length === 0) {
      throw new AppError('There is nothing to forward.', { code: 'CONTENT_REQUIRED', statusCode: 400 });
    }
    if (content.length > MAX_CONTENT_LENGTH) {
      throw new AppError('That message is too long to forward.', { code: 'CONTENT_TOO_LONG', statusCode: 400 });
    }
    if (!listSignalTargets().some((target) => target.sessionId === input.sessionId)) {
      throw new AppError('That conversation cannot receive messages.', {
        code: 'SIGNAL_TARGET_NOT_ALLOWED',
        statusCode: 400,
      });
    }
    return toScheduledMessage(scheduledMessagesDb.create({
      userId: input.userId,
      sessionId: input.sessionId,
      content,
      options: {
        forwarded: true,
        attachments,
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
      },
      scheduledFor: new Date(),
    }));
  },

  /** 신호를 받을 수 있는 대화. 화면에서 보낼 곳을 고를 때 쓴다. */
  listSignalTargets(): SignalTarget[] {
    return listSignalTargets();
  },

  listForSession(userId: number, sessionId: string): ScheduledMessage[] {
    return scheduledMessagesDb.listForSession(userId, sessionId).map(toScheduledMessage);
  },

  listPending(userId: number): ScheduledMessage[] {
    return scheduledMessagesDb.listPendingForUser(userId).map(toScheduledMessage);
  },

  /** Cancels a pending message, or dismisses a failed one. */
  cancel(userId: number, id: string): void {
    if (!scheduledMessagesDb.cancel(userId, id)) {
      throw new AppError('That message has already been sent or cancelled.', {
        code: 'SCHEDULED_MESSAGE_NOT_PENDING',
        statusCode: 409,
      });
    }
  },
};
