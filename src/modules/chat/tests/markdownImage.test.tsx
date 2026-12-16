import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { TranscriptRenderContext } from '@/modules/chat/context/TranscriptRenderContext';
import { Markdown } from '@/modules/chat/transcript/Markdown';
import { ProjectRootProvider } from '@/modules/chat/transcript/projectRoot';
import { PaletteOpsProvider, usePaletteOpsRegister } from '@/modules/command-palette';

/** 서버에 물어본 파일 경로. */
let requested: string[] = [];
let status = 200;

beforeEach(() => {
  requested = [];
  status = 200;
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(String(input), 'http://localhost');
    assert.equal(url.pathname, '/api/file-tree/projects/p1/files/content');
    requested.push(url.searchParams.get('path') ?? '');
    return new Response(status === 200 ? 'png' : '{}', { status });
  });
  URL.createObjectURL = () => 'blob:picture';
  URL.revokeObjectURL = () => undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const renderMarkdown = (markdown: string, opened: string[] = []) => {
  const Harness = () => {
    usePaletteOpsRegister({ openDocument: (path: string) => opened.push(path) });
    return (
      <ProjectRootProvider root="/w/app" projectId="p1">
        <Markdown>{markdown}</Markdown>
      </ProjectRootProvider>
    );
  };
  return render(<PaletteOpsProvider><Harness /></PaletteOpsProvider>);
};

test.each([
  ['![비교](out/compare.png)', 'out/compare.png'],
  ['![비교](/w/app/out/compare.png)', '/w/app/out/compare.png'],
  ['![비교](file:///w/app/out/compare.png)', '/w/app/out/compare.png'],
  ['![비교](<결과 그림/왼쪽 1.png>)', '결과 그림/왼쪽 1.png'],
  ['![비교](%EA%B7%B8%EB%A6%BC%201.png)', '그림 1.png'],
])('%s 는 파일을 받아 보여 준다', async (markdown, path) => {
  const { container } = renderMarkdown(markdown);

  await waitFor(() => assert.ok(container.querySelector('img')));
  assert.equal(container.querySelector('img')?.getAttribute('src'), 'blob:picture');
  assert.deepEqual(requested, [path]);
});

test('그림을 누르면 크게 보고 Escape 로 닫는다', async () => {
  const { container } = renderMarkdown('![비교](a.png)');
  await waitFor(() => assert.ok(container.querySelector('img')));

  fireEvent.click(container.querySelector('button')!);
  assert.ok(document.querySelector('[role="dialog"] img'));
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

test('못 찾은 그림은 파일명으로 보이고 누르면 연다', async () => {
  status = 404;
  const opened: string[] = [];
  const { container } = renderMarkdown('![비교](out/none.png)', opened);

  await waitFor(() => assert.match(container.textContent ?? '', /none\.png/));
  assert.equal(container.querySelector('img'), null);
  fireEvent.click(container.querySelector('[role="button"]')!);
  assert.deepEqual(opened, ['out/none.png']);
});

test('받은 파일이 그림이 아니면 파일명으로 바꾼다', async () => {
  const { container } = renderMarkdown('![비교](broken.png)');
  await waitFor(() => assert.ok(container.querySelector('img')));
  fireEvent.error(container.querySelector('img')!);
  assert.equal(container.querySelector('img'), null);
  assert.match(container.textContent ?? '', /broken\.png/);
});

test('웹 주소와 data 그림은 서버를 거치지 않는다', () => {
  for (const src of ['https://example.com/a.png', 'data:image/png;base64,AAAA']) {
    const { container, unmount } = renderMarkdown(`![a](${src})`);
    assert.equal(container.querySelector('img')?.getAttribute('src'), src);
    unmount();
  }
  assert.deepEqual(requested, []);
});

test('링크로 감싼 그림을 누르면 확대하지 않는다', () => {
  const { container } = renderMarkdown('[![배지](https://example.com/b.svg)](https://example.com)');
  container.querySelector('a')!.addEventListener('click', (event) => event.preventDefault());
  fireEvent.click(container.querySelector('button')!);
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

test('위험한 주소는 계속 지운다', () => {
  const { container } = renderMarkdown('[x](javascript:alert(1)) [y](data:text/html,hi) ![z](javascript:alert(1))');
  assert.doesNotMatch(container.innerHTML, /javascript:|data:text/);
  assert.deepEqual(requested, []);
});

test('영상은 그림으로 내려받지 않는다', () => {
  const { container } = renderMarkdown('![영상](clip.mp4)');
  assert.match(container.textContent ?? '', /clip\.mp4/);
  assert.deepEqual(requested, []);
});

test('내보낸 문서에는 자리 표시 대신 파일명을 남긴다', () => {
  const html = renderToStaticMarkup(
    <TranscriptRenderContext.Provider value={{ isExporting: true }}>
      <Markdown>{'![비교](out/compare.png)'}</Markdown>
    </TranscriptRenderContext.Provider>,
  );
  assert.match(html, /compare\.png/);
  assert.doesNotMatch(html, /animate-pulse/);
});
