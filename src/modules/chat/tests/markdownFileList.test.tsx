import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { PaletteOpsProvider, usePaletteOpsRegister } from '@/modules/command-palette';

/** 목록에서 누를 수 있는 이름을 모두 눌러, 보이는 이름과 열린 경로를 모은다. */
const openAll = (markdown: string): string[][] => {
  const opened: string[] = [];
  const Harness = () => {
    usePaletteOpsRegister({ openDocument: (path: string) => opened.push(path) });
    return <Markdown>{markdown}</Markdown>;
  };
  const { container, unmount } = render(<PaletteOpsProvider><Harness /></PaletteOpsProvider>);
  // 폴더(`out/`)는 열지 않고 다운로드 메뉴만 띄우므로, 실제로 연 이름만 모은다.
  const pairs: string[][] = [];
  for (const element of container.querySelectorAll('li [role="button"]')) {
    const before = opened.length;
    fireEvent.click(element);
    if (opened.length > before) pairs.push([element.textContent ?? '', opened[opened.length - 1]]);
  }
  unmount();
  return pairs;
};

test('이름만 적힌 목록은 바로 위 글의 폴더에서 연다', () => {
  assert.deepEqual(
    openAll('이전 결과는 `source/old/`에, 파일은 `creations/aira/`에 있습니다:\n\n- aira-3d.html\n- `aira-face.png`\n- other/x.png'),
    [
      ['aira-3d.html', 'creations/aira/aira-3d.html'],
      ['aira-face.png', 'creations/aira/aira-face.png'],
      ['other/x.png', 'other/x.png'],
    ],
  );
});

test('폴더가 없으면 이름 그대로 열고, 안쪽 목록은 위 줄의 폴더를 쓴다', () => {
  assert.deepEqual(openAll('만든 파일:\n\n1. a.png'), [['a.png', 'a.png']]);
  assert.deepEqual(openAll('- `out/`\n  - b.png'), [['b.png', 'out/b.png']]);
});

test('설명이 붙은 줄과 파일이 아닌 말은 그대로 둔다', () => {
  assert.deepEqual(openAll('- Node.js\n- Dockerfile\n- v1.2.3\n- example.com\n- a.png 를 봤습니다\n- *.png\n- https://x.com/a.png'), []);
});

test('목록의 소리 파일은 폴더를 붙여 재생 단추가 된다', () => {
  const { container } = render(
    <PaletteOpsProvider><Markdown>{'`tracks/`에 있습니다.\n\n- song.flac'}</Markdown></PaletteOpsProvider>,
  );
  assert.match(container.querySelector('li button')?.getAttribute('aria-label') ?? '', /tracks\/song\.flac/);
});
