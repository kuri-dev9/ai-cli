import assert from 'node:assert/strict';

import { test } from 'vitest';

import { formatMediaDate, formatMediaDuration, formatMediaShortDate } from '@/modules/media-library/utils/mediaMeta';

test('formatMediaDuration reads as a clock, padding only where it must', () => {
  assert.equal(formatMediaDuration(34), '0:34');
  assert.equal(formatMediaDuration(60), '1:00');
  assert.equal(formatMediaDuration(240), '4:00');
  assert.equal(formatMediaDuration(3723), '1:02:03');
});

test('formatMediaDuration returns null while the length is still unknown', () => {
  // A media element reports NaN or Infinity until it has read the metadata.
  assert.equal(formatMediaDuration(null), null);
  assert.equal(formatMediaDuration(Number.NaN), null);
  assert.equal(formatMediaDuration(Number.POSITIVE_INFINITY), null);
  assert.equal(formatMediaDuration(-1), null);
});

test('formatMediaDate accepts both shapes the server sends', () => {
  // ISO from the folder listing, HTTP date from the Last-Modified header.
  assert.ok(formatMediaDate('2026-10-03T10:00:00.000Z', 'en-US'));
  assert.ok(formatMediaDate('Sat, 03 Oct 2026 10:00:00 GMT', 'en-US'));
});

test('formatMediaDate returns null for a missing or unreadable value', () => {
  assert.equal(formatMediaDate(null, 'en-US'), null);
  assert.equal(formatMediaDate(undefined, 'en-US'), null);
  assert.equal(formatMediaDate('not a date', 'en-US'), null);
});

test('formatMediaShortDate keeps the row short and adds the year only when it differs', () => {
  const now = new Date(2026, 10, 19, 12, 0);
  assert.equal(formatMediaShortDate(new Date(2026, 10, 16, 9, 5).toISOString(), now), '11/16 09:05');
  assert.equal(formatMediaShortDate(new Date(2025, 0, 2, 21, 30).toISOString(), now), '2025/01/02 21:30');
  assert.equal(formatMediaShortDate('not a date', now), null);
});
