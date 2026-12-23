import assert from 'node:assert/strict';

import { render, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, test } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { ProjectRootProvider } from '@/modules/chat/transcript/projectRoot';
import { PaletteOpsProvider, usePaletteOpsRegister } from '@/modules/command-palette';
import { storeAuthToken } from '@/shared/authToken';

// JWT-shaped string; only the payload is ever decoded (see authToken.test.ts).
const makeToken = () => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 3600 })}.sig`;
};

beforeEach(() => {
  localStorage.clear();
  // The player streams from an authenticated URL, so a usable token must exist.
  storeAuthToken(makeToken());
});

afterEach(() => {
  document.body.innerHTML = '';
});

/**
 * `opened` collects the paths the palette's file-open operation is handed, which
 * is how a code block's play control reaches the media panel.
 */
const renderMarkdown = (markdown: string, opened: string[] = []) => {
  const Harness = () => {
    usePaletteOpsRegister({ openFileInEditor: (path: string) => opened.push(path) });
    return <Markdown>{markdown}</Markdown>;
  };

  return render(
    <PaletteOpsProvider>
      <Harness />
    </PaletteOpsProvider>,
  );
};

test('clicking an audio path opens a player underneath it', () => {
  const track = '/Users/me/Music/tracks/7079962e-84c6-4666-8290-c7c3baf82e66-0.flac';
  const { container } = renderMarkdown(`파일: \`${track}\` (4.3MB, FLAC)`);

  const button = container.querySelector('button');
  assert.ok(button, 'a playable path must be actionable');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(container.querySelector('audio'), null, 'the player stays closed until asked for');

  fireEvent.click(button);

  const audio = container.querySelector('audio');
  assert.ok(audio, 'the player opens in place');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(audio.hasAttribute('controls'), true);

  // It must stream from the media endpoint rather than download a blob first.
  const src = new URL(audio.getAttribute('src') ?? '', 'http://localhost');
  assert.equal(src.pathname, '/api/file-tree/media/content');
  assert.equal(src.searchParams.get('path'), track);
  assert.ok(src.searchParams.get('token'), 'a media element cannot send the auth header');
});

test('clicking again collapses the player', () => {
  const { container } = renderMarkdown('`/Users/me/tracks/song.flac`');
  const button = container.querySelector('button');
  assert.ok(button);

  fireEvent.click(button);
  assert.ok(container.querySelector('audio'));

  fireEvent.click(button);
  assert.equal(container.querySelector('audio'), null);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('a video path opens a video element instead', () => {
  const { container } = renderMarkdown('`/Users/me/clips/demo.mp4`');
  const button = container.querySelector('button');
  assert.ok(button);

  fireEvent.click(button);

  assert.ok(container.querySelector('video'), 'video must not be squeezed into an audio element');
  assert.equal(container.querySelector('audio'), null);
});

test('ordinary inline code is left as inert code', () => {
  // Identifiers, MIME types and non-playable files must not become buttons.
  for (const span of ['rate_track', 'lyrics', 'audio/flac', 'src/presets/compile.ts', 'package.json', 'v1.37.3']) {
    const { container } = renderMarkdown(`\`${span}\``);
    // 소스 파일에는 "보기" 단추가 붙을 수 있다. 여기서 막는 것은 재생 단추뿐이다.
    assert.equal(container.querySelector('button[aria-expanded]'), null, `${span} must not be a play button`);
    assert.ok(container.querySelector('code'), `${span} must stay code`);
    document.body.innerHTML = '';
  }
});

test('a shell snippet that merely ends in a media extension is not a path', () => {
  // `afplay ~/x.flac` ends in .flac but is a command, not something to open.
  const { container } = renderMarkdown('`afplay ~/Music/tracks/song.flac`');

  assert.equal(container.querySelector('button'), null);
  assert.ok(container.querySelector('code'));
});

test('상대 경로는 대화의 프로젝트 폴더 기준으로 바꿔서 재생한다', () => {
  // 서버는 상대 경로를 자기 작업 폴더(ai-cli) 기준으로 풀어 파일을 못 찾았다.
  const { container } = render(
    <PaletteOpsProvider>
      <ProjectRootProvider root="/Users/me/proj/SoriForge">
        <Markdown>{'새 곡: `tracks/20261116-2148_한-정거장만-더.flac`'}</Markdown>
      </ProjectRootProvider>
    </PaletteOpsProvider>,
  );

  fireEvent.click(container.querySelector('button')!);
  const src = new URL(container.querySelector('audio')?.getAttribute('src') ?? '', 'http://localhost');
  assert.equal(src.searchParams.get('path'), '/Users/me/proj/SoriForge/tracks/20261116-2148_한-정거장만-더.flac');
});

test('재생 경로를 우클릭하면 보기 없이 경로 복사·Finder 열기·다운로드가 뜬다', () => {
  const { container } = renderMarkdown('`/Users/me/tracks/song.flac`');

  fireEvent.contextMenu(container.querySelector('button')!, { clientX: 5, clientY: 5 });
  const items = [...document.querySelectorAll('[role="menuitem"]')];
  assert.equal(items.length, 3);
  assert.equal(container.querySelector('audio'), null, '우클릭은 재생기를 열지 않는다');

  // 이 파일의 afterEach 가 body 를 비우기 전에 포털 메뉴를 닫아 둔다.
  fireEvent.keyDown(window, { key: 'Escape' });
  assert.equal(document.querySelector('[role="menu"]'), null);
});
