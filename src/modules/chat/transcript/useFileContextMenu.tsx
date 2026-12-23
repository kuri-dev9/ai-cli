import { useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, Eye, FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useProjectPathResolver } from '@/modules/chat/transcript/projectRoot';
import { usePaletteOps } from '@/modules/command-palette';
import { api, fileDownloadUrl } from '@/shared/api';
import { copyTextToClipboard } from '@/shared/utils';

// 메뉴가 화면 밖으로 나가지 않게 가늠하는 크기. 실제 크기는 항목 수에 따라 조금 다르다.
const MENU_WIDTH = 200;
const MENU_ITEM_HEIGHT = 30;

type FileContextMenuOptions = {
  /** [보기] 를 넣을지. 누르면 이미 재생되는 미디어처럼 왼쪽 클릭이 따로 있는 곳은 뺀다. */
  canView?: boolean;
};

type MenuPosition = { left: number; top: number };

/**
 * 파일 이름 우클릭 메뉴. 마우스를 놓은 자리 바로 아래에 [보기] [경로 복사]
 * [Finder 에서 보기] [다운로드] 를 세로로 띄운다. 다운로드는 다른 PC 에서 붙었을 때 그 PC 로 받는 길이다. 마우스를 올리기만 해서는 뜨지 않는다.
 *
 * 반환한 `onContextMenu` 를 이름 요소에 달고 `menu` 를 그 옆에 렌더한다.
 */
export function useFileContextMenu(filePath: string, { canView = true }: FileContextMenuOptions = {}) {
  const { t } = useTranslation('chat');
  const { openDocument } = usePaletteOps();
  const resolvePath = useProjectPathResolver();
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const [copied, setCopied] = useState(false);
  const [revealFailed, setRevealFailed] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const open = position !== null;
  const close = () => setPosition(null);

  const onContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const itemCount = canView ? 4 : 3;
    const menuHeight = itemCount * MENU_ITEM_HEIGHT + 8;
    // 마우스 바로 아래에 띄운다. 화면 아래·오른쪽이 모자라면 안쪽으로 당긴다.
    const top = event.clientY + 2 + menuHeight > window.innerHeight
      ? Math.max(8, event.clientY - menuHeight - 2)
      : event.clientY + 2;
    const left = Math.max(8, Math.min(event.clientX, window.innerWidth - MENU_WIDTH - 8));
    setCopied(false);
    setRevealFailed(false);
    setPosition({ left, top });
  };

  // 바깥을 누르거나, 스크롤하거나, Esc 를 누르면 닫는다.
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const itemClassName =
    'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent';

  const menu = open && createPortal(
    <div
      ref={menuRef}
      role="menu"
      style={{ position: 'fixed', left: position.left, top: position.top, minWidth: MENU_WIDTH, zIndex: 9999 }}
      onContextMenu={(event) => event.preventDefault()}
      className="flex flex-col rounded-lg border border-border bg-popover p-1 shadow-lg"
    >
      {canView && (
        <button
          type="button"
          role="menuitem"
          className={itemClassName}
          onClick={() => {
            close();
            openDocument(filePath);
          }}
        >
          <Eye aria-hidden="true" className="h-3.5 w-3.5" />
          {t('codeBlock.viewDocument')}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        className={itemClassName}
        onClick={() => {
          void copyTextToClipboard(filePath).then((success) => {
            if (success) setCopied(true);
          });
        }}
      >
        {copied ? <Check aria-hidden="true" className="h-3.5 w-3.5 text-green-600" /> : <Copy aria-hidden="true" className="h-3.5 w-3.5" />}
        {copied ? t('codeBlock.copied') : t('codeBlock.copyPath')}
      </button>
      <button
        type="button"
        role="menuitem"
        className={itemClassName}
        onClick={() => {
          void api.revealInFileManager(resolvePath(filePath))
            .then((response) => {
              if (response.ok) close();
              else setRevealFailed(true);
            })
            .catch(() => setRevealFailed(true));
        }}
      >
        <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" />
        {revealFailed ? t('codeBlock.revealFailed') : t('codeBlock.revealInFileManager')}
      </button>
      <a
        role="menuitem"
        className={itemClassName}
        // 누르는 순간 주소를 만든다. 메뉴를 연 뒤 토큰이 바뀌었어도 새 토큰으로 받는다.
        href="#"
        onClick={(event) => {
          event.preventDefault();
          const url = fileDownloadUrl(resolvePath(filePath));
          close();
          if (!url) return;
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = '';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        }}
      >
        <Download aria-hidden="true" className="h-3.5 w-3.5" />
        {t('codeBlock.download')}
      </a>
    </div>,
    document.body,
  );

  return { onContextMenu, menu, open };
}
