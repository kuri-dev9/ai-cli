import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Clock } from 'lucide-react';

import { api } from '@/shared/api';
import type { SignalTarget } from '@/shared/types';
import { cn } from '@/shared/utils';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import {
  ComposerMenuHeading,
  ComposerMenuItem,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat/composer/ComposerMenuPrimitives';

type ScheduleMessagePopoverProps = {
  disabled: boolean;
  /** `targetSessionId` 는 다른 대화로 보낼 때만 실린다. */
  onSchedule: (scheduledFor: Date, targetSessionId?: string | null) => void;
  /**
   * 지금 대화. 주면 받을 대화를 고를 수 있다 — 같은 프로젝트든 다른 프로젝트든
   * 다른 대화를 깨우거나 그 대화에 예약을 건다. 룸 입력창은 주지 않는다.
   */
  sourceSessionId?: string | null;
};

/** 고르는 목록에 한 번에 보이는 대화 수. */
const MAX_TARGET_RESULTS = 8;

function describeTarget(target: SignalTarget): string {
  return [target.projectLabel, target.title || '(untitled)'].filter(Boolean).join(' · ');
}

function matchesTarget(target: SignalTarget, query: string): boolean {
  const wanted = query.trim().toLowerCase().replace(/^[@#]/u, '');
  if (!wanted) return true;
  return target.title.toLowerCase().includes(wanted)
    || target.projectName.toLowerCase().includes(wanted)
    || target.projectLabel.toLowerCase().includes(wanted)
    || target.shortId.includes(wanted);
}

/** Offsets people actually mean when they say "later". */
const QUICK_OFFSETS_MINUTES = [15, 60, 8 * 60, 24 * 60];

/**
 * Turns the picker's `datetime-local` value into an absolute instant.
 *
 * That input carries no zone, and `new Date(value)` reads it in the browser's
 * — which is what the user meant, since they picked it off their own clock.
 * Converting here means the server stores one unambiguous instant, so the
 * schedule does not move if they are on another device when it fires.
 */
function readLocalDateTime(value: string): Date | null {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toLocalInputValue(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/**
 * Rendered by chat's ChatComposer beside the send button so the message in the
 * box can be sent later instead of now.
 */
export function ScheduleMessagePopover({ disabled, onSchedule, sourceSessionId }: ScheduleMessagePopoverProps) {
  const { t } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  // Portalled and anchored like the model and permission menus: the composer
  // sits inside the scrolling transcript's stacking context, so a popover
  // positioned inside it is clipped by the message pane.
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);
  // Seeded an hour out, because a picker that opens on "now" is never what
  // scheduling means.
  const [customValue, setCustomValue] = useState(() => toLocalInputValue(new Date(Date.now() + 3_600_000)));

  const canPickTarget = Boolean(sourceSessionId);
  const [targets, setTargets] = useState<SignalTarget[] | null>(null);
  const [target, setTarget] = useState<SignalTarget | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [targetQuery, setTargetQuery] = useState('');

  // 대화를 옮기면 고른 곳을 처음(이 대화)으로 돌린다.
  useEffect(() => {
    setTarget(null);
    setPickerOpen(false);
  }, [sourceSessionId]);

  // 목록은 고르기를 펼칠 때 한 번 읽는다. 열 때마다 새로 읽어 새 대화도 보이게 한다.
  useEffect(() => {
    if (!pickerOpen || !canPickTarget) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const response = await api.scheduledMessages.targets();
        const payload = await response.json();
        if (!cancelled) setTargets(Array.isArray(payload?.data) ? payload.data : []);
      } catch (error) {
        console.error('Failed to load signal targets:', error);
        if (!cancelled) setTargets([]);
      }
    })();
    return () => { cancelled = true; };
  }, [canPickTarget, pickerOpen]);

  const visibleTargets = useMemo(() => {
    if (!targets) return [];
    const sourceProject = targets.find((candidate) => candidate.sessionId === sourceSessionId)?.projectPath ?? null;
    return targets
      .filter((candidate) => candidate.sessionId !== sourceSessionId && candidate.title && matchesTarget(candidate, targetQuery))
      // 같은 프로젝트의 대화를 먼저 보인다.
      .sort((a, b) => Number(b.projectPath === sourceProject) - Number(a.projectPath === sourceProject) || a.title.localeCompare(b.title))
      .slice(0, MAX_TARGET_RESULTS);
  }, [sourceSessionId, targetQuery, targets]);

  const toOther = Boolean(target && target.sessionId !== sourceSessionId);

  const commit = (scheduledFor: Date) => {
    onSchedule(scheduledFor, toOther ? target!.sessionId : null);
    setIsOpen(false);
    setPickerOpen(false);
    setTarget(null);
  };

  const ariaLabel = t('schedule.trigger');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={ariaLabel}
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground transition-colors',
          disabled ? 'cursor-not-allowed opacity-40' : 'hover:bg-muted hover:text-foreground',
          isOpen && 'text-foreground',
        )}
      >
        <Clock className="h-4 w-4" />
      </button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={ariaLabel}>
          {canPickTarget && (
            <>
              <ComposerMenuHeading>{t('schedule.target.label')}</ComposerMenuHeading>
              <ComposerMenuItem
                label={target ? describeTarget(target) : t('schedule.target.current')}
                description={target
                  ? `${target.isRoom ? `${t('schedule.target.room')} · ` : ''}${target.provider} #${target.shortId}`
                  : t('schedule.target.change')}
                isSelected={false}
                role="menuitem"
                onSelect={() => setPickerOpen((current) => !current)}
              />
              {pickerOpen && (
                <div className="px-2.5 pb-1.5">
                  <input
                    type="text"
                    autoFocus
                    value={targetQuery}
                    onChange={(event) => setTargetQuery(event.target.value)}
                    placeholder={t('schedule.target.search')}
                    className="w-full rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground"
                  />
                  <div className="mt-1 max-h-56 overflow-y-auto">
                    <ComposerMenuItem
                      label={t('schedule.target.current')}
                      isSelected={!target}
                      onSelect={() => { setTarget(null); setPickerOpen(false); }}
                    />
                    {targets === null && (
                      <p className="px-2.5 py-1 text-[11px] text-muted-foreground">…</p>
                    )}
                    {targets !== null && visibleTargets.length === 0 && (
                      <p className="px-2.5 py-1 text-[11px] text-muted-foreground">{t('schedule.target.none')}</p>
                    )}
                    {visibleTargets.map((candidate) => (
                      <ComposerMenuItem
                        key={candidate.sessionId}
                        label={describeTarget(candidate)}
                        description={`${candidate.isRoom ? `${t('schedule.target.room')} · ` : ''}${candidate.provider} #${candidate.shortId}`}
                        isSelected={target?.sessionId === candidate.sessionId}
                        onSelect={() => { setTarget(candidate); setPickerOpen(false); }}
                      />
                    ))}
                  </div>
                </div>
              )}
              <ComposerMenuSeparator />
            </>
          )}
          <ComposerMenuHeading>{t('schedule.heading')}</ComposerMenuHeading>
          {toOther && (
            <ComposerMenuItem
              label={t('schedule.target.now')}
              isSelected={false}
              onSelect={() => commit(new Date())}
            />
          )}
          {QUICK_OFFSETS_MINUTES.map((minutes) => (
            <ComposerMenuItem
              key={minutes}
              label={t(`schedule.in.${minutes}`)}
              description={new Date(Date.now() + minutes * 60_000).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
              isSelected={false}
              onSelect={() => commit(new Date(Date.now() + minutes * 60_000))}
            />
          ))}

          <ComposerMenuSeparator />
          <div className="px-2.5 pb-1.5">
            <label className="block text-[11px] font-medium text-muted-foreground" htmlFor="schedule-at">
              {t('schedule.customLabel')}
            </label>
            <input
              id="schedule-at"
              type="datetime-local"
              value={customValue}
              onChange={(event) => setCustomValue(event.target.value)}
              className="mt-1 w-full rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-foreground"
            />
            <button
              type="button"
              onClick={() => {
                const parsed = readLocalDateTime(customValue);
                if (parsed) commit(parsed);
              }}
              className="mt-2 w-full rounded-md bg-primary px-2 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              {t('schedule.confirm')}
            </button>
          </div>
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}
