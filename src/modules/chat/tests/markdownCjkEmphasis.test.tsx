import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import { afterEach, test } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { PaletteOpsProvider } from '@/modules/command-palette';

afterEach(() => {
  document.body.innerHTML = '';
});

const renderMarkdown = (markdown: string) => render(
  <PaletteOpsProvider>
    <Markdown>{markdown}</Markdown>
  </PaletteOpsProvider>,
);

test('닫는 따옴표 뒤에 조사가 붙은 굵게도 굵게로 보인다', () => {
  // CommonMark 규칙으로는 `"` 다음의 `**` 뒤에 글자(조사)가 바로 오면 닫히지 않아
  // `**` 가 그대로 화면에 남았다.
  const { container } = renderMarkdown('언어를 **"한국어 ↔ 일본어"**로 골라요. **"녹음할 화자 수"**를 고르세요.');
  const bold = [...container.querySelectorAll('strong')].map((node) => node.textContent);
  assert.deepEqual(bold, ['"한국어 ↔ 일본어"', '"녹음할 화자 수"']);
  assert.ok(!container.textContent?.includes('**'), container.textContent ?? '');
});

test('영어 문장의 굵게 규칙은 그대로다', () => {
  const { container } = renderMarkdown('Use **bold** here, but 2**3**4 stays literal-ish and a ** b ** is not bold.');
  const bold = [...container.querySelectorAll('strong')].map((node) => node.textContent);
  assert.ok(bold.includes('bold'));
  assert.ok(!bold.includes(' b '));
});

test('한 문단의 물결표 범위 두 개가 취소선으로 이어지지 않는다', () => {
  // 물결표 하나도 취소선으로 받던 때는 `97%, 지연 3` 이 통째로 그어졌다.
  const { container } = renderMarkdown('언어 판별 95~97%, 지연 3~5초입니다.');
  assert.equal(container.querySelector('del'), null);
  assert.ok(container.textContent?.includes('95~97%, 지연 3~5초'), container.textContent ?? '');
});

test('물결표 두 개는 여전히 취소선이다', () => {
  const { container } = renderMarkdown('~~취소~~했다');
  assert.equal(container.querySelector('del')?.textContent, '취소');
});
