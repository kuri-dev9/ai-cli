import { SPEAKER_COLORS } from '@/shared/constants';
import type { RoomParticipant } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { cn, getAgentMark } from '@/shared/utils';

/** One participant's colour set, so its chip, badge and cards always match. */
export const participantColor = (participant: RoomParticipant | undefined) =>
  SPEAKER_COLORS[(participant?.position ?? 0) % SPEAKER_COLORS.length];

/**
 * A participant's name tag: colour dot, provider logo, name, role and host or
 * departed marks. Used across the room view — chips, reply cards, mention list.
 */
export function ParticipantBadge({
  participant,
  hostLabel,
  leftLabel,
  standbyLabel,
  compact = false,
}: {
  participant: RoomParticipant | undefined;
  hostLabel: string;
  /** Set for a member who has left, to mark their earlier entries. */
  leftLabel?: string;
  /** Set to mark a roster member waiting to be called by name. */
  standbyLabel?: string;
  /**
   * Drops the role and the host mark, leaving the dot, logo and name. Used by
   * the room's participant strip, where a full room would otherwise wrap the
   * status bar onto a second line.
   */
  compact?: boolean;
}) {
  const color = participantColor(participant);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className={cn('h-2 w-2 flex-shrink-0 rounded-full', color.dot)} aria-hidden />
      <LLMProviderLogo provider={getAgentMark(participant?.provider ?? 'claude', participant?.localModel)} className="h-3.5 w-3.5 flex-shrink-0" />
      <span className={cn('truncate font-semibold', compact ? 'text-xs' : 'text-sm', color.text)}>
        {participant?.displayName ?? '?'}
      </span>
      {!compact && participant?.roleName && (
        <span className="min-w-0 shrink-[4] truncate text-xs text-muted-foreground">{participant.roleName}</span>
      )}
      {!compact && participant?.isHost && (
        <span className="flex-shrink-0 whitespace-nowrap rounded bg-muted px-1 text-[10px] text-muted-foreground">{hostLabel}</span>
      )}
      {/*
        "대기" 는 아직 한 번도 불린 적 없다는 뜻이다. 불려서 일한 적 있는
        멤버는 세션이 남아 있으므로 붙이지 않는다 — 방금 일을 마치고 쉬는
        참가자에게 "대기" 가 붙으면 일을 안 한 것처럼 보인다.
      */}
      {standbyLabel && participant?.status === 'standby' && !participant.sessionId && (
        <span className="flex-shrink-0 whitespace-nowrap rounded border border-dashed border-muted-foreground/40 px-1 text-[10px] text-muted-foreground">
          {standbyLabel}
        </span>
      )}
      {leftLabel && (
        <span className="flex-shrink-0 whitespace-nowrap rounded bg-muted px-1 text-[10px] text-muted-foreground">{leftLabel}</span>
      )}
    </span>
  );
}
