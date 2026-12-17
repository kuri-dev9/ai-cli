import { useRef } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import MessageCopyControl from '@/modules/chat/transcript/MessageCopyControl';

/** 표를 탭으로 나눈 글로 바꾼다. 엑셀·구글 시트에 붙이면 칸이 그대로 나뉜다. */
const tableToText = (table: HTMLTableElement): string =>
  [...table.rows]
    .map((row) => [...row.cells]
      .map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim())
      .join('\t'))
    .join('\n');

/**
 * 답변 속 표. 마우스를 올리면 머리글 줄 오른쪽 끝에 표 복사 단추가 뜬다.
 * 마지막 머리글 칸에 단추 자리를 늘 비워 두어 글자를 가리거나 밀지 않는다.
 *
 * chat 의 Markdown 이 `table` 렌더러로 쓴다.
 */
export function MarkdownTable({ children }: { children?: ReactNode }) {
  const { t } = useTranslation('chat');
  const isExporting = useIsExportingTranscript();
  const tableRef = useRef<HTMLTableElement>(null);

  return (
    <div className="group/table relative my-3">
      <div className="overflow-x-auto rounded-lg border border-border">
        {/* my-0 cancels Tailwind Typography's table margin, which would show as blank bands inside the border */}
        <table ref={tableRef} className="my-0 min-w-full border-collapse text-sm [&_th:last-child]:pr-9">{children}</table>
      </div>
      {!isExporting && (
        <div className="absolute right-1.5 top-1.5 flex rounded bg-muted opacity-0 transition-opacity focus-within:opacity-100 group-hover/table:opacity-100">
          <MessageCopyControl
            content={() => (tableRef.current ? tableToText(tableRef.current) : '')}
            label={t('copyMessage.copyTable')}
          />
        </div>
      )}
    </div>
  );
}
