import type { ReactNode } from 'react';

import { useFileContextMenu } from '@/modules/chat/transcript/useFileContextMenu';
import { usePaletteOps } from '@/modules/command-palette';

type FileReferenceMenuProps = {
  /** 열고 복사할 경로. 줄 번호(`:12`)는 이미 뗀 값이다. */
  filePath: string;
  /** 보기로 열 수 있는지. 못 여는 것(zip, 폴더 등)은 누르면 메뉴를 띄워 다운로드를 고르게 한다. */
  canView?: boolean;
  children: ReactNode;
};

/**
 * 답변 속 파일 이름(인라인 코드). 누르면 바로 보기로 열고, 우클릭하면 마우스
 * 아래에 메뉴가 뜬다. 이름마다 단추를 늘어놓으면 `a.png`, `.svg`, `.py` 처럼
 * 붙어 있는 이름 사이가 어지러워져서 필요할 때만 꺼낸다.
 */
export function FileReferenceMenu({ filePath, canView = true, children }: FileReferenceMenuProps) {
  const { openDocument } = usePaletteOps();
  const { onContextMenu, menu, open } = useFileContextMenu(filePath, { canView });

  return (
    <>
      <span
        role="button"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={open}
        title={filePath}
        className="cursor-pointer decoration-dotted underline-offset-2 hover:underline"
        // 휴대폰처럼 우클릭이 없는 곳에서도 메뉴를 열 수 있게, 못 여는 파일은 눌러도 메뉴를 띄운다.
        onClick={(event) => (canView ? openDocument(filePath) : onContextMenu(event))}
        onContextMenu={onContextMenu}
        onKeyDown={(event) => {
          if ((event.key === 'Enter' || event.key === ' ') && canView) {
            event.preventDefault();
            openDocument(filePath);
          }
        }}
      >
        {children}
      </span>
      {menu}
    </>
  );
}
