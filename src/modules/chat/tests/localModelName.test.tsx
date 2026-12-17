import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { test } from 'vitest';

import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { LLMProviderLogo } from '@/shared/ui';
import { getAgentMark } from '@/shared/utils';

const qwen = { accountId: 'a', name: 'Qwen4 35B', model: 'Qwen4-35B-A3B-oQ4e-mtp' };

const renderReply = (localModel?: typeof qwen) => render(
  <UiPreferencesProvider>
    <MessageComponent
      message={{ type: 'assistant', content: '안녕하세요', timestamp: '2026-12-17T02:00:00.000Z' }}
      prevMessage={null}
      createDiff={() => []}
      provider={getAgentMark('claude', localModel)}
      agentName={localModel?.name}
    />
  </UiPreferencesProvider>,
);

test('로컬 모델의 답에는 Claude 대신 그 모델의 이름과 로고를 보인다', () => {
  renderReply(qwen);
  assert.ok(screen.getByText('Qwen4 35B'));
  assert.ok(screen.getByRole('img', { name: 'Qwen' }));
  assert.equal(screen.queryByText('Claude'), null);
});

test('Claude 의 답은 그대로 Claude 로 적는다', () => {
  renderReply();
  assert.ok(screen.getByText('Claude'));
});

test('모델 이름으로 로고를 고르고, 모르는 모델은 칩 모양으로 둔다', () => {
  const logoOf = (model: string) => {
    const { container, unmount } = render(<LLMProviderLogo provider={`local:${model}`} />);
    const label = container.querySelector('svg')?.getAttribute('aria-label') ?? null;
    unmount();
    return label;
  };
  assert.equal(logoOf('gemma4:12b'), 'Gemma');
  assert.equal(logoOf('gpt-oss:20b'), 'OpenAI');
  assert.equal(logoOf('DeepSeek-R1-Distill-Qwen-32B'), 'DeepSeek');
  assert.equal(logoOf('my-own-model'), null);
});
