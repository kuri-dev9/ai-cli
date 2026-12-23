import assert from 'node:assert/strict';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { PaletteOpsProvider, usePaletteOpsRegister } from '@/modules/command-palette';

/**
 * 답변 속 파일 이름은 그 자리에 단추를 늘어놓지 않는다. 누르면 바로 보기로 열고,
 * 우클릭하면 마우스 아래에 [보기] [경로 복사] [Finder 에서 보기] 메뉴가 뜬다.
 * 마우스를 올리기만 해서는 아무것도 뜨지 않는다.
 */

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

/** `opened` 는 "보기" 가 문서 열기 동작에 넘긴 경로를 모은다. */
const renderMarkdown = (markdown: string, opened: string[] = []) => {
  const Harness = () => {
    usePaletteOpsRegister({ openDocument: (path: string) => opened.push(path) });
    return <Markdown>{markdown}</Markdown>;
  };

  return render(
    <PaletteOpsProvider>
      <Harness />
    </PaletteOpsProvider>,
  );
};

/** 메뉴를 여는 파일 이름들. 글자 순서대로. */
const fileReferences = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]')];

const openAndView = (reference: HTMLElement) => {
  fireEvent.contextMenu(reference, { clientX: 100, clientY: 100 });
  fireEvent.click(screen.getByRole('menuitem', { name: /codeBlock.viewDocument|^보기$|^View$/ }));
};

test('이름 옆에 단추를 늘어놓지 않는다', () => {
  const { container } = renderMarkdown('v0.5로 올렸습니다(`Probe_장애대응_가이드_초안.md`).');

  assert.equal(container.querySelector('button'), null);
  assert.equal(fileReferences(container).length, 1);
});

test('마우스를 올려 두기만 해서는 메뉴가 뜨지 않는다', () => {
  vi.useFakeTimers();
  const { container } = renderMarkdown('`output/가이드_v1.0.docx` 를 만들었습니다.');
  const [reference] = fileReferences(container);

  fireEvent.mouseEnter(reference);
  act(() => {
    vi.advanceTimersByTime(2000);
  });
  assert.equal(screen.queryByRole('menu'), null);
});

test('누르면 메뉴 없이 바로 그 파일을 보기로 연다', () => {
  const opened: string[] = [];
  const { container } = renderMarkdown('`output/가이드_v1.0.docx` 를 만들었습니다.', opened);

  fireEvent.click(fileReferences(container)[0]);
  assert.equal(screen.queryByRole('menu'), null);
  assert.deepEqual(opened, ['output/가이드_v1.0.docx']);
});

test('우클릭하면 마우스 바로 아래에 네 항목 메뉴가 뜨고, 보기를 누르면 닫힌다', () => {
  const opened: string[] = [];
  const { container } = renderMarkdown('`output/Probe_장애_대응_가이드_v1.0.docx` 를 새로 만들었습니다.', opened);
  const [reference] = fileReferences(container);

  fireEvent.contextMenu(reference, { clientX: 120, clientY: 80 });
  const menu = screen.getByRole('menu');
  assert.equal(menu.style.left, '120px');
  assert.equal(menu.style.top, '82px');
  assert.equal(screen.getAllByRole('menuitem').length, 4);

  fireEvent.click(screen.getAllByRole('menuitem')[0]);
  assert.deepEqual(opened, ['output/Probe_장애_대응_가이드_v1.0.docx']);
  assert.equal(screen.queryByRole('menu'), null);
});

test('바깥을 누르면 메뉴가 닫힌다', () => {
  const { container } = renderMarkdown('`docs/a.md`');
  fireEvent.contextMenu(fileReferences(container)[0], { clientX: 10, clientY: 10 });
  screen.getByRole('menu');

  fireEvent.mouseDown(document.body);
  assert.equal(screen.queryByRole('menu'), null);
});

test('이어진 이름은 각자 자기 파일을 연다. 확장자만 적힌 줄임말은 파일이 아니다', () => {
  const opened: string[] = [];
  const { container } = renderMarkdown(
    '그림을 새로 디자인해 `fig_packet_flow.png`, `.svg`, `.py` 를 덮어썼습니다. `images/` 밖은 그대로입니다.',
    opened,
  );

  const references = fileReferences(container);
  // `images/` 는 폴더라 보기는 없고 다운로드 메뉴만 단다.
  assert.deepEqual(references.map((reference) => reference.textContent), ['fig_packet_flow.png', 'images/']);
  openAndView(references[0]);
  assert.deepEqual(opened, ['fig_packet_flow.png']);
});

test('줄 번호는 떼고, 소스·문서·이미지 파일 모두 메뉴를 단다', () => {
  const opened: string[] = [];
  const { container } = renderMarkdown(
    '`docs/guide.html:12` `apps-script/Code.gs` `scripts/build_docx.py` `report.xlsx` `Dockerfile`',
    opened,
  );

  for (const reference of fileReferences(container)) {
    openAndView(reference);
  }
  assert.deepEqual(opened, ['docs/guide.html', 'apps-script/Code.gs', 'scripts/build_docx.py', 'report.xlsx', 'Dockerfile']);
});

test('명령·와일드카드·URL·점이 든 코드 이름·버전에는 달지 않는다', () => {
  const { container } = renderMarkdown(
    '`cat README.md` `*.md` `https://example.com/a.html` `chrome://extensions` '
      + '`api.renameProject` `process.env` `v0.2.0` `N건 · X.Xh` `weekly` `.py`',
  );

  assert.equal(fileReferences(container).length, 0);
});
