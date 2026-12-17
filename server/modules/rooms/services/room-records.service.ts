import type { RoomMessageRow, RoomParticipantRow, RoomRow } from '@/modules/database/index.js';
import { isLocalClaudeAccount } from '@/modules/providers/index.js';
import { normalizeAttachmentDescriptors } from '@/shared/image-attachments.js';
import type {
  RoomAttachment,
  RoomMessage,
  RoomMessageHandoff,
  RoomParticipant,
  RoomParticipantStatus,
  RoomPermissionMode,
  RoomTask,
  RoomTurnKind,
} from '@/shared/types.js';

const ROOM_TURN_KINDS: RoomTurnKind[] = ['reply', 'plan', 'task', 'comment', 'summary'];

/**
 * 저장된 행을 화면·턴 엔진이 쓰는 모양으로 바꾼다. 룸 서비스와 턴 엔진이 같이
 * 쓰므로 한곳에 둔다.
 */

const ROOM_PERMISSION_MODES: RoomPermissionMode[] = ['ask', 'read', 'full'];

/** 알 수 없는 값은 가장 조심스러운 `ask` 로 읽는다. */
export function parseRoomPermissionMode(value: unknown): RoomPermissionMode {
  return ROOM_PERMISSION_MODES.includes(value as RoomPermissionMode)
    ? (value as RoomPermissionMode)
    : 'ask';
}

const ROOM_PARTICIPANT_STATUSES: RoomParticipantStatus[] = ['active', 'standby', 'summoned'];

/** 알 수 없는 값은 상주로 읽는다. 룸이 호출형이 되기 전의 행이 그렇다. */
export function parseRoomParticipantStatus(value: unknown): RoomParticipantStatus {
  return ROOM_PARTICIPANT_STATUSES.includes(value as RoomParticipantStatus)
    ? (value as RoomParticipantStatus)
    : 'active';
}

/**
 * 방장은 따로 정했으면 그 참가자, 아니면 원래 대화의 참가자다. 원래 대화는
 * 룸이 사는 자리라 바뀌지 않지만, 방장 권한은 다른 참가자에게 넘길 수 있다.
 */
export function toRoomParticipant(row: RoomParticipantRow, room: RoomRow): RoomParticipant {
  const isOrigin = row.session_id !== null && row.session_id === room.host_session_id;
  return {
    participantId: row.participant_id,
    roomId: row.room_id,
    sessionId: row.session_id,
    provider: row.provider,
    model: row.model,
    effort: row.effort ?? null,
    claudeAccountId: row.claude_account_id ?? null,
    ...(isLocalClaudeAccount(row.claude_account_id) ? { isLocalModel: true as const } : {}),
    displayName: row.display_name,
    roleName: row.role_name,
    rolePrompt: row.role_prompt,
    persona: row.persona,
    status: parseRoomParticipantStatus(row.status),
    position: row.position,
    isHost: room.leader_participant_id ? row.participant_id === room.leader_participant_id : isOrigin,
    isOrigin,
    permissionMode: parseRoomPermissionMode(row.permission_mode ?? room.permission_mode),
  };
}

/** 저장된 JSON 을 읽는다. 깨진 값은 첨부가 없는 것으로 본다. */
function parseStoredAttachments(value: string | null): RoomAttachment[] {
  if (!value) {
    return [];
  }
  try {
    return normalizeAttachmentDescriptors(JSON.parse(value));
  } catch {
    return [];
  }
}

/** 넘김 표시를 저장할 한 줄로. 표시가 없으면 NULL 이다. */
export function serializeHandoff(handoff: RoomMessageHandoff | null): string | null {
  if (!handoff) return null;
  if (handoff.kind === 'mention') return `mention:${handoff.participantId}`;
  if (handoff.kind === 'group') return `group:${handoff.participantIds.join(',')}`;
  return handoff.kind;
}

function parseStoredHandoff(value: string | null): RoomMessageHandoff | null {
  if (value === 'done' || value === 'pass') return { kind: value };
  if (value?.startsWith('mention:')) return { kind: 'mention', participantId: value.slice('mention:'.length) };
  if (value?.startsWith('group:')) return { kind: 'group', participantIds: value.slice('group:'.length).split(',').filter(Boolean) };
  return null;
}

/**
 * SQLite `CURRENT_TIMESTAMP` 은 시간대 표시 없는 UTC(`2026-10-30 09:19:51`)다.
 * 그대로 넘기면 브라우저가 현지 시각으로 읽어 한국에서는 9시간 이르게 보인다.
 * ISO(UTC `Z`)로 바꿔 넘긴다. 이미 시간대가 붙은 값은 그대로 둔다.
 */
export function toIsoTimestamp(value: string): string {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
}

function parseStoredTask(value: string | null): RoomTask | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<RoomTask>;
    return typeof parsed.text === 'string' ? { text: parsed.text, canEdit: parsed.canEdit === true } : null;
  } catch {
    return null;
  }
}

export function toRoomMessage(row: RoomMessageRow): RoomMessage {
  const status = row.status === 'aborted' || row.status === 'error' ? row.status : 'complete';
  return {
    id: row.id,
    roomId: row.room_id,
    speaker: row.speaker,
    text: row.text,
    status,
    sessionId: row.session_id,
    attachments: parseStoredAttachments(row.attachments),
    finalText: row.final_text ?? null,
    handoff: parseStoredHandoff(row.handoff ?? null),
    turnKind: ROOM_TURN_KINDS.includes(row.turn_kind as RoomTurnKind) ? row.turn_kind as RoomTurnKind : null,
    task: parseStoredTask(row.task ?? null),
    createdAt: toIsoTimestamp(row.created_at),
  };
}
