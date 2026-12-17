import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { test } from 'vitest';

import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { getAgentMark } from '@/shared/utils';

const renderReply = (isLocalModel: boolean) => render(
  <UiPreferencesProvider>
    <MessageComponent
      message={{ type: 'assistant', content: '안녕하세요', timestamp: '2026-12-17T02:00:00.000Z' }}
      prevMessage={null}
      createDiff={() => []}
      provider={getAgentMark('claude', isLocalModel)}
    />
  </UiPreferencesProvider>,
);

test('로컬 모델의 답에는 Claude 대신 로컬 모델이라고 적는다', () => {
  renderReply(true);
  assert.ok(screen.getByText('로컬 모델'));
  assert.equal(screen.queryByText('Claude'), null);
});

test('Claude 의 답은 그대로 Claude 로 적는다', () => {
  renderReply(false);
  assert.ok(screen.getByText('Claude'));
});
