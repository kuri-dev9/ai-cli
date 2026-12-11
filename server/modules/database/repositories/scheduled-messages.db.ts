import { randomUUID } from 'node:crypto';

import { getConnection } from '@/modules/database/connection.js';

export type ScheduledMessageStatus = 'pending' | 'sent' | 'failed' | 'cancelled';

export type ScheduledMessageRow = {
  id: string;
  user_id: number;
  session_id: string;
  content: string;
  options: string;
  scheduled_for: string;
  status: ScheduledMessageStatus;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
};

const COLUMNS =
  'id, user_id, session_id, content, options, scheduled_for, status, failure_reason, created_at, updated_at';

export const scheduledMessagesDb = {
  create(input: {
    userId: number;
    sessionId: string;
    content: string;
    options: unknown;
    scheduledFor: Date;
  }): ScheduledMessageRow {
    const db = getConnection();
    const id = randomUUID();

    db.prepare(
      `INSERT INTO scheduled_messages (id, user_id, session_id, content, options, scheduled_for, status)
       VALUES (?, ?, ?, ?, ?, ?, 'pending')`
    ).run(
      id,
      input.userId,
      input.sessionId,
      input.content,
      JSON.stringify(input.options ?? {}),
      input.scheduledFor.toISOString(),
    );

    return db.prepare(`SELECT ${COLUMNS} FROM scheduled_messages WHERE id = ?`).get(id) as ScheduledMessageRow;
  },

  /**
   * Everything still to come or recently resolved, newest schedule first.
   * 하루가 지난 실패는 지운 것으로 치고(cancelled) 뺀다 — 지난 실패가 남아 새로 생긴
   * 문제처럼 보였다.
   */
  listForSession(userId: number, sessionId: string): ScheduledMessageRow[] {
    const db = getConnection();
    db.prepare(
      `UPDATE scheduled_messages
       SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND session_id = ? AND status = 'failed'
         AND updated_at < datetime('now', '-1 day')`
    ).run(userId, sessionId);
    return db
      .prepare(
        `SELECT ${COLUMNS} FROM scheduled_messages
         WHERE user_id = ? AND session_id = ?
         ORDER BY scheduled_for ASC`
      )
      .all(userId, sessionId) as ScheduledMessageRow[];
  },

  /**
   * 한 세션 앞으로 걸린, 아직 나가지 않은 예약. 사용자를 가리지 않는다 — 룸
   * 참가자가 자기 룸의 예약을 보고 고르거나 지우는 데 쓴다.
   */
  listPendingForSession(sessionId: string): ScheduledMessageRow[] {
    return getConnection()
      .prepare(
        `SELECT ${COLUMNS} FROM scheduled_messages
         WHERE session_id = ? AND status = 'pending'
         ORDER BY scheduled_for ASC`
      )
      .all(sessionId) as ScheduledMessageRow[];
  },

  listPendingForUser(userId: number): ScheduledMessageRow[] {
    return getConnection()
      .prepare(
        `SELECT ${COLUMNS} FROM scheduled_messages
         WHERE user_id = ? AND status = 'pending'
         ORDER BY scheduled_for ASC`
      )
      .all(userId) as ScheduledMessageRow[];
  },

  /** 아직 나가지 않은 예약 중 가장 이른 시각. 디스패처가 그 순간에 깨어나려고 쓴다. */
  nextPendingAt(): Date | null {
    const row = getConnection()
      .prepare(
        `SELECT scheduled_for FROM scheduled_messages
         WHERE status = 'pending'
         ORDER BY scheduled_for ASC
         LIMIT 1`
      )
      .get() as { scheduled_for: string } | undefined;
    if (!row) return null;
    const at = new Date(row.scheduled_for);
    return Number.isNaN(at.getTime()) ? null : at;
  },

  /**
   * Claims every message whose time has passed, marking them in the same
   * statement that selects them.
   *
   * Claiming is what makes a missed schedule work: the server can be down at
   * the moment a message was due, and the next poll after it starts picks the
   * message up instead of skipping it. Doing it in one transaction is what
   * stops two overlapping polls from sending the same message twice.
   */
  claimDue(now: Date): ScheduledMessageRow[] {
    const db = getConnection();
    const nowIso = now.toISOString();

    return db.transaction(() => {
      const due = db
        .prepare(
          `SELECT ${COLUMNS} FROM scheduled_messages
           WHERE status = 'pending' AND scheduled_for <= ?
           ORDER BY scheduled_for ASC`
        )
        .all(nowIso) as ScheduledMessageRow[];

      for (const row of due) {
        db.prepare(
          `UPDATE scheduled_messages SET status = 'sent', updated_at = CURRENT_TIMESTAMP WHERE id = ?`
        ).run(row.id);
      }

      return due;
    })();
  },

  /**
   * 가져간 예약을 다시 기다리게 한다. 다른 대화에서 온 신호가, 받는 대화가
   * 일하는 중이라 지금 못 들어갈 때 쓴다 — 신호는 그 일을 끊지 않고 뒤에 선다.
   */
  reschedule(id: string, at: Date): void {
    getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET status = 'pending', scheduled_for = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(at.toISOString(), id);
  },

  /**
   * 아직 기다리는 예약 하나를 가져간다(보낸 것으로 표시한다). 이미 나갔거나 다른
   * 쪽이 먼저 가져갔으면 false. AI 가 받은함에서 신호를 직접 읽을 때 쓴다.
   */
  claimPending(id: string): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE scheduled_messages SET status = 'sent', updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'pending'`
      )
      .run(id);
    return result.changes > 0;
  },

  markFailed(id: string, reason: string): void {
    getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(reason.slice(0, 500), id);
  },

  /**
   * Cancels a pending message, or dismisses a failed one so its banner goes
   * away. Returns false when it had already fired successfully.
   */
  cancel(userId: number, id: string): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE scheduled_messages
         SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND user_id = ? AND status IN ('pending', 'failed')`
      )
      .run(id, userId);

    return result.changes > 0;
  },
};
