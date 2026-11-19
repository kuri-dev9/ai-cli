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
