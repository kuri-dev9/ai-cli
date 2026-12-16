import { useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Download, Maximize2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Dialog, DialogContent, DialogTitle } from '@/shared/ui/Dialog';
import { cn } from '@/shared/utils';

const IMAGE_SCALE = 2;
const ACTIONS_ATTRIBUTE = 'data-figure-actions';

/**
 * 화면에 보이는 모습 그대로 PNG 로 만든다. 차트는 SVG 와 HTML(범례·제목)이 섞여 있고
 * 색이 CSS 변수에서 오므로, 계산된 스타일을 박은 사본을 foreignObject 에 넣어 그린다.
 */
async function renderToPng(source: HTMLElement): Promise<Blob> {
  const { width, height } = source.getBoundingClientRect();
  const clone = source.cloneNode(true) as HTMLElement;
  const originals = [source, ...source.querySelectorAll('*')];
  const copies = [clone, ...clone.querySelectorAll('*')];
  originals.forEach((element, index) => {
    const style = getComputedStyle(element);
    const inlined = Array.from(style, (name) => `${name}:${style.getPropertyValue(name)};`).join('');
    // 그림 안에서는 웹 글꼴을 쓸 수 없어 글자 너비가 조금 달라진다. 한 줄이던 글이 꺾이거나 잘리지 않게 한다.
    const isSingleLine = element instanceof HTMLElement
      && element.childElementCount === 0
      && element.offsetHeight < Number.parseFloat(style.fontSize) * 2
      && element.scrollWidth <= element.offsetWidth;
    copies[index].setAttribute(
      'style',
      `${inlined}animation:none;transition:none;${isSingleLine ? 'white-space:nowrap;overflow:visible;' : ''}`,
    );
  });
  clone.querySelectorAll(`[${ACTIONS_ATTRIBUTE}]`).forEach((element) => element.remove());
  clone.style.margin = '0';

  const markup = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`;
  const image = new Image();
  // blob: 주소로 읽으면 캔버스가 오염돼 저장할 수 없다.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * IMAGE_SCALE);
  canvas.height = Math.ceil(height * IMAGE_SCALE);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas is unavailable');
  context.scale(IMAGE_SCALE, IMAGE_SCALE);
  context.drawImage(image, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('empty image'))), 'image/png');
  });
}

type FigureActionsProps = {
  /** 파일 이름과 크게 보기 창의 제목. */
  title: string;
  /** 이미지로 저장할 상자. 이 버튼들은 그림에서 빠진다. */
  targetRef: RefObject<HTMLElement>;
  /** 크게 보기 창에 그릴 내용. 창을 열 때만 그린다. */
  renderExpanded: () => ReactNode;
  className?: string;
};

/**
 * 크게 보기와 이미지 저장 버튼. charts 모듈의 ChartBlock 과 code-editor 모듈의
 * MermaidDiagram 이 답변 속 그림에 붙인다.
 */
export function FigureActions({ title, targetRef, renderExpanded, className }: FigureActionsProps) {
  const { t } = useTranslation('common');
  // 크게 보기 창이 열렸는지.
  const [expanded, setExpanded] = useState(false);
  // 브라우저가 그림을 이미지로 바꾸지 못했는지. 버튼 색과 설명으로 알린다.
  const [saveFailed, setSaveFailed] = useState(false);

  const save = async () => {
    if (!targetRef.current) return;
    try {
      const url = URL.createObjectURL(await renderToPng(targetRef.current));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'figure'}.png`;
      link.click();
      URL.revokeObjectURL(url);
      setSaveFailed(false);
    } catch (error) {
      console.error('Failed to save the figure as an image:', error);
      setSaveFailed(true);
    }
  };

  const buttonClassName = 'rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground';
  const saveLabel = saveFailed ? t('figure.saveFailed') : t('figure.save');

  return (
    <div {...{ [ACTIONS_ATTRIBUTE]: '' }} className={cn('flex shrink-0 items-center', className)}>
      <button type="button" onClick={() => void save()} title={saveLabel} aria-label={saveLabel} className={cn(buttonClassName, saveFailed && 'text-destructive')}>
        <Download className="h-3.5 w-3.5" />
      </button>
      <button type="button" onClick={() => setExpanded(true)} title={t('figure.expand')} aria-label={t('figure.expand')} className={buttonClassName}>
        <Maximize2 className="h-3.5 w-3.5" />
      </button>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="flex h-[90dvh] w-[95vw] max-w-[95vw] flex-col overflow-hidden rounded-2xl p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <DialogTitle className="not-sr-only truncate text-sm font-semibold">{title}</DialogTitle>
            <button type="button" onClick={() => setExpanded(false)} aria-label={t('figure.close')} className={buttonClassName}>
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">{renderExpanded()}</div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
