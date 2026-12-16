import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, test } from 'vitest';

import ChartsSettings from '@/modules/settings/tabs/ChartsSettings';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

beforeEach(resetUserPreferences);

const frequencyButtons = () => screen.getAllByRole('button') as HTMLButtonElement[];

test('저장한 적이 없으면 켜짐·보통이다', () => {
  render(<ChartsSettings />);
  assert.equal(screen.getByRole('switch').getAttribute('aria-checked'), 'true');
  assert.deepEqual(frequencyButtons().map((button) => button.getAttribute('aria-pressed')), ['false', 'true', 'false']);
});

test('빈도를 바꾼 뒤 껐다 켜도 고른 빈도가 남는다', () => {
  render(<ChartsSettings />);
  fireEvent.click(frequencyButtons()[2]);
  fireEvent.click(screen.getByRole('switch'));
  assert.deepEqual(readUserPreference('chartSettings', null), { enabled: false, frequency: 'more' });
  assert.ok(frequencyButtons().every((button) => button.disabled));

  fireEvent.click(screen.getByRole('switch'));
  assert.deepEqual(readUserPreference('chartSettings', null), { enabled: true, frequency: 'more' });
});

test('알 수 없는 값이 저장돼 있으면 기본값으로 읽는다', () => {
  writeUserPreference('chartSettings', { frequency: 'always' });
  render(<ChartsSettings />);
  assert.equal(frequencyButtons()[1].getAttribute('aria-pressed'), 'true');
});
