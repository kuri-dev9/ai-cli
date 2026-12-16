import assert from 'node:assert/strict';

import { beforeEach, test } from 'vitest';

import { readChatWidth, startChatWidthSync, writeChatWidth } from '@/shared/chatWidth';
import { resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

const appliedWidth = () => document.documentElement.style.getPropertyValue('--chat-max-width');

beforeEach(() => {
  localStorage.clear();
  resetUserPreferences();
  document.documentElement.removeAttribute('style');
});

test('고른 적이 없거나 모르는 값이면 넓게 보인다', () => {
  assert.equal(readChatWidth(), 'wide');
  writeUserPreference('chatWidth', 'huge');
  assert.equal(readChatWidth(), 'wide');
});

test('폭을 바꾸면 새로고침 없이 바로 반영된다', () => {
  const stop = startChatWidthSync();
  try {
    const before = appliedWidth();
    writeChatWidth('full');
    assert.notEqual(appliedWidth(), before);
    assert.equal(appliedWidth(), '100%');
  } finally {
    stop();
  }
});
