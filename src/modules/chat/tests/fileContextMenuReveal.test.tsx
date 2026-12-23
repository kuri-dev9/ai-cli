import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { ProjectRootProvider } from '@/modules/chat/transcript/projectRoot';
import { PaletteOpsProvider } from '@/modules/command-palette';
import { api } from '@/shared/api';

afterEach(() => {
  vi.restoreAllMocks();
});

/** 서버 응답(.then) 이 화면에 반영될 때까지 기다린다. */
const flush = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test('Finder 에서 보기는 프로젝트 기준 절대 경로로 서버에 요청하고 메뉴를 닫는다', async () => {
  const reveal = vi.spyOn(api, 'revealInFileManager').mockResolvedValue({ ok: true } as Response);
  const { container } = render(
    <PaletteOpsProvider>
      <ProjectRootProvider root="/Users/me/proj/SoriForge">
        <Markdown>{'`docs/plan.md` 를 고쳤습니다.'}</Markdown>
      </ProjectRootProvider>
    </PaletteOpsProvider>,
  );

  fireEvent.contextMenu(container.querySelector('[aria-haspopup="menu"]')!, { clientX: 10, clientY: 10 });
  fireEvent.click(screen.getAllByRole('menuitem')[2]);
  await flush();

  assert.deepEqual(reveal.mock.calls, [['/Users/me/proj/SoriForge/docs/plan.md']]);
  assert.equal(screen.queryByRole('menu'), null);
});

test('열지 못하면 메뉴를 닫지 않고 실패를 알린다', async () => {
  vi.spyOn(api, 'revealInFileManager').mockResolvedValue({ ok: false } as Response);
  const { container } = render(
    <PaletteOpsProvider>
      <Markdown>{'`docs/plan.md`'}</Markdown>
    </PaletteOpsProvider>,
  );

  fireEvent.contextMenu(container.querySelector('[aria-haspopup="menu"]')!, { clientX: 10, clientY: 10 });
  const item = screen.getAllByRole('menuitem')[2];
  fireEvent.click(item);
  await flush();

  assert.match(item.textContent ?? '', /revealFailed|열지 못했습니다|Could not open/);
  screen.getByRole('menu');
  fireEvent.keyDown(window, { key: 'Escape' });
});

test('다운로드는 프로젝트 기준 절대 경로를 토큰과 함께 링크로 받는다', async () => {
  const { storeAuthToken } = await import('@/shared/authToken');
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/u, '');
  const now = Math.floor(Date.now() / 1000);
  storeAuthToken(`${encode({ alg: 'HS256' })}.${encode({ iat: now, exp: now + 3600 })}.sig`);
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.getAttribute('href') ?? '');
  });
  const { container } = render(
    <PaletteOpsProvider>
      <ProjectRootProvider root="/Users/me/proj/SoriForge">
        <Markdown>{'`out/결과.zip` 을 만들었습니다.'}</Markdown>
      </ProjectRootProvider>
    </PaletteOpsProvider>,
  );

  fireEvent.contextMenu(container.querySelector('[aria-haspopup="menu"]')!, { clientX: 10, clientY: 10 });
  fireEvent.click(screen.getByRole('menuitem', { name: '다운로드' }));

  assert.equal(clicked.length, 1);
  const url = new URL(clicked[0], 'http://localhost');
  assert.equal(url.pathname, '/api/file-tree/download');
  assert.equal(url.searchParams.get('path'), '/Users/me/proj/SoriForge/out/결과.zip');
  assert.ok(url.searchParams.get('token'));
  assert.equal(screen.queryByRole('menu'), null);
  localStorage.clear();
});

test('보기로 못 여는 파일·폴더는 눌러도 메뉴가 뜨고, 코드 이름에는 메뉴를 달지 않는다', () => {
  const { container } = render(
    <PaletteOpsProvider>
      <Markdown>{'`out/build/` `a.zip` `console.log` `npm run build`'}</Markdown>
    </PaletteOpsProvider>,
  );
  const references = container.querySelectorAll('[aria-haspopup="menu"]');
  assert.deepEqual([...references].map((element) => element.getAttribute('title')), ['out/build/', 'a.zip']);
  fireEvent.click(references[0]);
  assert.deepEqual(screen.getAllByRole('menuitem').map((item) => item.textContent), ['경로 복사', 'Finder에서 보기', '다운로드']);
});
