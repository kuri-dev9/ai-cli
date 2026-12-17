import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { test, vi } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage } from '@/shared/types';

const reply = (content: string, second: number, isStreaming = true): ChatMessage => ({
  type: 'assistant',
  content,
  timestamp: `2026-12-17T00:00:0${second}.000Z`,
  isStreaming,
});

const renderReply = (message: ChatMessage) => (
  <UiPreferencesProvider>
    <MessageComponent
      key={getIntrinsicMessageKey(message)}
      message={message}
      prevMessage={null}
      createDiff={() => []}
      provider="claude"
    />
  </UiPreferencesProvider>
);

test('답을 받는 동안 글이 늘고 시각이 바뀌어도 줄과 복사 단추를 다시 만들지 않는다', () => {
  const { container, rerender } = render(renderReply(reply('네, 가능', 1)));
  const row = container.querySelector('.chat-message');
  const icon = container.querySelector('button[aria-label="메시지 복사"] svg');
  assert.ok(row && icon);

  rerender(renderReply(reply('네, 가능합니다. 지금 얼굴은 눈, 코, 입의 위치가', 2)));
  rerender(renderReply(reply('네, 가능합니다. 지금 얼굴은 눈, 코, 입의 위치가 시트와 맞습니다.', 3)));

  assert.equal(container.querySelector('.chat-message'), row);
  assert.equal(container.querySelector('button[aria-label="메시지 복사"] svg'), icon);
});

test('다 받은 답은 서로 다른 키를 가진다', () => {
  assert.notEqual(
    getIntrinsicMessageKey(reply('같은 글', 1, false)),
    getIntrinsicMessageKey(reply('같은 글', 2, false)),
  );
});

test('표 복사 단추는 칸을 탭으로 나눠 복사한다', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const { getByLabelText } = render(<Markdown>{'| 순서 | 부위 |\n|---|---|\n| 1 | **눈** |\n| 2 | |'}</Markdown>);

  fireEvent.click(getByLabelText('표 복사'));

  await waitFor(() => assert.equal(writeText.mock.calls.length, 1));
  assert.equal(writeText.mock.calls[0][0], '순서\t부위\n1\t눈\n2\t');
  vi.unstubAllGlobals();
});
