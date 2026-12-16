import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImageOff } from 'lucide-react';

import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { ImageLightbox } from '@/modules/chat/transcript/ChatMessageImages';
import { FileReferenceMenu } from '@/modules/chat/transcript/FileReferenceMenu';
import { useChatProjectId } from '@/modules/chat/transcript/projectRoot';
import { getPreviewKind } from '@/modules/code-editor';
import { api } from '@/shared/api';

type MarkdownImageProps = {
  src?: string;
  alt?: string;
};

/** 브라우저가 그대로 불러올 수 있는 주소. 나머지는 모두 작업 폴더의 파일로 본다. */
const isWebImage = (src: string): boolean => /^(https?:|data:|blob:|\/\/)/i.test(src);

/** 마크다운이 `%20`, `%ED%95%9C` 처럼 바꿔 둔 주소를 실제 파일 경로로 되돌린다. */
const toFilePath = (src: string): string => {
  const withoutScheme = src.replace(/^file:\/\/(localhost)?/i, '');
  try {
    return decodeURIComponent(withoutScheme);
  } catch {
    // 파일 이름에 `%` 가 그대로 들어 있는 경우(`100%.png`)
    return withoutScheme;
  }
};

/**
 * 답변에 `![설명](그림.png)` 로 들어온 그림.
 *
 * 파일 경로를 `<img src>` 에 그대로 넣으면 웹 주소로 요청해 깨진다. 파일은 인증
 * 헤더가 있어야 읽을 수 있어 blob 으로 받아 보여 준다. 상대 경로는 원문 그대로
 * 보낸다 — 프로젝트 기준으로 풀고, 없으면 하위 폴더까지 찾는 일은 서버가 한다.
 *
 * chat 의 Markdown 이 `img` 렌더러로 쓴다.
 */
export function MarkdownImage({ src = '', alt = '' }: MarkdownImageProps) {
  const { t } = useTranslation();
  const projectId = useChatProjectId();
  // 내보낸 문서에서는 effect 가 돌지 않아 파일을 받을 수 없다. 처음부터 이름을 쓴다.
  const isExporting = useIsExportingTranscript();
  const isWeb = isWebImage(src);
  const filePath = isWeb ? '' : toFilePath(src);
  // 파일에서 받아 온 그림의 blob 주소. 받기 전에는 null.
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  // 파일을 못 찾았거나 그림으로 읽을 수 없으면 true. 깨진 표시 대신 이름을 보여 준다.
  const [failed, setFailed] = useState(false);
  // 그림을 눌러 전체 화면으로 보고 있는지.
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setBlobUrl(null);
    setFailed(false);
    if (!filePath) {
      return;
    }
    // 영상·음악을 그림 문법으로 적은 경우 통째로 내려받지 않는다.
    const kind = getPreviewKind(filePath);
    if (!projectId || kind === 'video' || kind === 'audio') {
      setFailed(true);
      return;
    }

    const controller = new AbortController();
    let objectUrl: string | null = null;
    const load = async () => {
      try {
        const response = await api.readFileBlob(projectId, filePath, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`Image request failed: ${response.status}`);
        }
        const blob = await response.blob();
        if (controller.signal.aborted) {
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true);
        }
      }
    };
    void load();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [filePath, projectId]);

  if (!src) {
    return <>{alt}</>;
  }

  if (failed || (isExporting && !isWeb)) {
    const label = (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <ImageOff aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span className="break-all">
          {isWeb ? alt || src : filePath.split(/[\\/]/).pop() || filePath}
        </span>
      </span>
    );
    return isWeb ? label : <FileReferenceMenu filePath={filePath}>{label}</FileReferenceMenu>;
  }

  const shownSrc = isWeb ? src : blobUrl;
  if (!shownSrc) {
    return (
      <span
        role="status"
        aria-label={alt || filePath}
        className="my-1 block h-40 w-64 max-w-full animate-pulse rounded-lg border border-border/50 bg-muted"
      />
    );
  }

  const name = alt || filePath.split(/[\\/]/).pop() || '';
  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          // 링크로 감싼 그림(`[![배지](…)](주소)`)은 링크가 하던 일을 그대로 둔다.
          if (!event.currentTarget.closest('a')) {
            setExpanded(true);
          }
        }}
        aria-label={t('chat:misc.expandImage', { name })}
        className="my-1 inline-block max-w-full cursor-zoom-in overflow-hidden rounded-lg align-middle focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img
          src={shownSrc}
          alt={alt}
          onError={() => setFailed(true)}
          className="my-0 block h-auto max-h-[28rem] w-auto max-w-full"
        />
      </button>
      {expanded && <ImageLightbox src={shownSrc} alt={name} onClose={() => setExpanded(false)} />}
    </>
  );
}
