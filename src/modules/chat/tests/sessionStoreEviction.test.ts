import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  CACHED_SESSION_TTL_MS,
  MAX_CACHED_SESSIONS,
  selectSlotsToEvict,
} from '@/modules/chat/hooks/useSessionStore';
import type { SessionStatus } from '@/modules/chat/hooks/useSessionStore';

const NOW = 1_800_000_000_000;

function slots(entries: Array<[string, number, SessionStatus?]>) {
  return new Map(entries.map(([sessionId, ageMs, status]) => [sessionId, { status: status ?? 'idle', _lastUsedAt: NOW - ageMs }]));
}

test('상한을 넘으면 가장 오래 안 쓴 대화부터 비운다', () => {
  const entries = Array.from({ length: MAX_CACHED_SESSIONS + 2 }, (_, index): [string, number] => [`s${index}`, index * 1000]);

  assert.deepEqual(selectSlotsToEvict(slots(entries), null, NOW), [`s${MAX_CACHED_SESSIONS + 1}`, `s${MAX_CACHED_SESSIONS}`]);
});

test('하루 넘게 안 쓴 대화는 상한 안이어도 비운다', () => {
  const result = selectSlotsToEvict(slots([['fresh', 1000], ['old', CACHED_SESSION_TTL_MS + 1]]), null, NOW);

  assert.deepEqual(result, ['old']);
});

test('보고 있는 대화와 불러오거나 받아 쓰는 중인 대화는 오래됐어도 남긴다', () => {
  const day = CACHED_SESSION_TTL_MS + 1;
  const result = selectSlotsToEvict(
    slots([['active', day], ['loading', day, 'loading'], ['streaming', day, 'streaming'], ['idle', day]]),
    'active',
    NOW,
  );

  assert.deepEqual(result, ['idle']);
});
