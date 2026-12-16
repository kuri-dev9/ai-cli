import assert from 'node:assert/strict';

import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { ThemeProvider } from '@/shared/context/ThemeContext';
import { resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

const renderMarkdown = (markdown: string) => render(<ThemeProvider><Markdown>{markdown}</Markdown></ThemeProvider>);

const block = (body: string) => `앞 글\n\n\`\`\`chart\n${body}\n\`\`\`\n\n뒷글`;

// jsdom 에는 canvas 가 없다. 라이브러리는 null 을 받으면 글자 폭을 0 으로 재고 넘어간다.
beforeEach(() => {
  resetUserPreferences();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

test('chart 블록은 차트로 그려지고 표로 바꿔 볼 수 있다', async () => {
  const { container } = renderMarkdown(
    block('{"type":"bar","title":"월별 매출","labels":["1월","2월"],"series":[{"name":"A","data":[1200,3400]}]}'),
  );

  await waitFor(() => assert.ok(container.querySelector('[class*="openui-bar-chart"]')), { timeout: 10000 });
  assert.ok(container.textContent?.includes('월별 매출'));
  assert.equal(container.querySelector('pre'), null);

  fireEvent.click(container.querySelector('button')!);
  assert.ok(container.querySelector('table')?.textContent?.includes('3,400'));
});

test('차트로 읽을 수 없는 블록은 원문을 보인다', () => {
  const { container } = renderMarkdown(block('{"type":"gauge"}'));
  assert.equal(container.querySelector('pre')?.textContent, '{"type":"gauge"}');
});

test('설정에서 끄면 지난 답의 차트도 표로 보이고, 다시 켜면 바로 돌아온다', async () => {
  writeUserPreference('chartSettings', { enabled: false, frequency: 'normal' });
  const { container } = renderMarkdown(
    block('{"type":"bar","title":"월별 매출","labels":["1월"],"series":[{"name":"A","data":[1200]}]}'),
  );
  assert.ok(container.querySelector('table')?.textContent?.includes('1,200'));
  assert.equal(container.querySelector('button'), null, '꺼져 있으면 차트로 바꾸는 버튼도 없다');

  act(() => writeUserPreference('chartSettings', { enabled: true, frequency: 'normal' }));
  await waitFor(() => assert.ok(container.querySelector('[class*="openui-bar-chart"]')));
});
