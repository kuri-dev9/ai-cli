import type { InlineCode, List, Parents, RootContent, Text } from 'mdast';

import { getPreviewKind, isViewableFile } from '@/modules/code-editor';

/** 목록 바로 위 글에 적힌 폴더. `creations/aira/` 처럼 `/` 로 끝나야 폴더로 본다. */
const FOLDER_PATTERN = /^[^\s*?]+\/$/;

/** 앞글에 여러 폴더가 있으면 목록에 가장 가까운 마지막 것을 쓴다. */
const findFolder = (block: RootContent | undefined): string | null => {
  if (block?.type !== 'paragraph' && block?.type !== 'heading') {
    return null;
  }
  const folders = block.children
    .filter((child): child is InlineCode => child.type === 'inlineCode')
    .map((child) => child.value.trim())
    .filter((value) => FOLDER_PATTERN.test(value) && !/^[a-z]+:\/\//i.test(value));
  return folders.at(-1) ?? null;
};

const isFileName = (name: string, folder: string | null, isPlainText: boolean): boolean => {
  if (!name || /[\s*?]/.test(name) || /^[a-z]+:\/\//i.test(name)) {
    return false;
  }
  const kind = getPreviewKind(name);
  const isMedia = kind === 'audio' || kind === 'video';
  if (!isViewableFile(name) && !isMedia) {
    return false;
  }
  if (!isPlainText || folder || name.includes('/')) {
    return true;
  }
  // 폴더 없이 글자로만 적힌 이름. `Node.js`, `Dockerfile` 같은 말과 헷갈리는 것은 뺀다.
  // 소리·영상은 경로가 있어야 재생할 수 있다.
  return !isMedia && name.includes('.') && !/\.js$/i.test(name);
};

const linkItems = (list: List, folder: string | null): void => {
  for (const item of list.children) {
    const paragraph = item.children[0];
    if (paragraph?.type !== 'paragraph' || paragraph.children.length !== 1) {
      continue;
    }
    const only = paragraph.children[0] as Text | InlineCode;
    if (only.type !== 'text' && only.type !== 'inlineCode') {
      continue;
    }
    const name = only.value.trim();
    if (!isFileName(name, folder, only.type === 'text')) {
      continue;
    }
    // 이미 경로로 적힌 이름에는 앞글의 폴더를 붙이지 않는다.
    const filePath = folder && !name.includes('/') ? `${folder}${name}` : name;
    paragraph.children = [{
      type: 'inlineCode',
      value: name,
      data: { hProperties: { 'data-file-path': filePath } },
    }];
  }
};

const visit = (parent: Parents): void => {
  parent.children.forEach((child, index) => {
    if (child.type === 'list') {
      linkItems(child, findFolder(parent.children[index - 1] as RootContent | undefined));
    }
    if ('children' in child) {
      visit(child as Parents);
    }
  });
};

/**
 * 파일 이름 하나만 적힌 목록 줄을 눌러서 열 수 있는 인라인 코드로 바꾸는 remark 플러그인.
 *
 * AI 는 "파일은 `creations/aira/`에 있습니다:" 라고 쓰고 아래에 이름만 나열하곤 한다.
 * 이름만으로는 다른 폴더의 같은 이름 파일이 열릴 수 있어, 바로 위 글의 폴더를 붙인
 * 경로를 `data-file-path` 로 함께 넘긴다. chat 의 Markdown 이 쓴다.
 */
export function remarkFileListItems() {
  return (tree: Parents): void => visit(tree);
}
