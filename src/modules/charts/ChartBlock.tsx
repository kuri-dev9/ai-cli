import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { useTranslation } from 'react-i18next';

import { parseChartSpec } from '@/modules/charts/utils/parseChartSpec';
import { useChartSettings } from '@/shared/hooks/useChartSettings';
import type { ChartSpec } from '@/shared/types';
import { FigureActions } from '@/shared/ui';

const ChartCanvas = lazy(() => import('@/modules/charts/ChartCanvas'));

const CHART_HEIGHT = 260;
/** 크게 보기 창에서 차트가 차지하는 화면 높이의 비율. 제목과 범례 자리를 남긴다. */
const EXPANDED_HEIGHT_RATIO = 0.68;
/** 제목 줄까지 더한 높이. 차트가 나타날 때 아래 글이 밀리지 않게 자리를 미리 잡는다. */
const PLACEHOLDER_HEIGHT = CHART_HEIGHT + 28;
const MAX_HORIZONTAL_HEIGHT = 640;

/** 가로 막대는 항목 수만큼 길어져야 스크롤 없이 다 보인다. 이름 줄 + 막대들, 그리고 축과 범례. */
const chartHeight = (spec: ChartSpec): number => {
  if (spec.type !== 'bar' || !spec.horizontal) return CHART_HEIGHT;
  const barsPerRow = spec.stacked ? 1 : spec.series.length;
  const legendHeight = spec.series.length > 1 ? 40 : 0;
  return Math.min(spec.labels.length * (40 + barsPerRow * 20) + 56 + legendHeight, MAX_HORIZONTAL_HEIGHT);
};

function ChartTable({ spec }: { spec: ChartSpec }) {
  const { t } = useTranslation('chat');
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="border-b border-border px-3 py-1.5 text-left font-semibold">{t('chart.item')}</th>
            {spec.series.map((item) => (
              <th key={item.name} className="border-b border-border px-3 py-1.5 text-right font-semibold">{item.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spec.labels.map((label, row) => (
            // 같은 이름의 항목이 둘 있을 수 있어 자리로 구분한다.
            <tr key={row}>
              <td className="border-b border-border/60 px-3 py-1.5">{label}</td>
              {spec.series.map((item) => (
                <td key={item.name} className="border-b border-border/60 px-3 py-1.5 text-right tabular-nums">
                  {item.data[row]?.toLocaleString() ?? '–'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type ChartBlockProps = {
  /** ```chart 블록의 본문(JSON). */
  code: string;
};

/**
 * Used by the chat module to render ```chart blocks in assistant messages.
 *
 * 쓰는 중에는 끝난 값까지만 그려 차트가 자라난다. 차트로 읽을 수 없으면 원문을,
 * 라이브러리를 불러오지 못하면 표를 보인다 — 오류 상자로 내용을 가리지 않는다.
 */
export default function ChartBlock({ code }: ChartBlockProps) {
  const { t } = useTranslation('chat');
  // 차트 대신 같은 값의 표를 보는지. 색만으로 구분하기 어렵거나 정확한 값이 필요할 때 쓴다.
  const [showTable, setShowTable] = useState(false);
  const [{ enabled }] = useChartSettings();
  const figureRef = useRef<HTMLDivElement>(null);
  const parsed = useMemo(() => parseChartSpec(code), [code]);

  if (parsed.status === 'invalid') {
    return (
      <pre className="my-3 overflow-x-auto rounded-xl border border-border bg-muted/50 p-4 font-mono text-[0.8125rem] leading-relaxed text-muted-foreground dark:bg-zinc-900">
        {code.trim()}
      </pre>
    );
  }

  if (parsed.status === 'incomplete') {
    return (
      <div
        className="my-3 flex items-center justify-center rounded-xl border border-border bg-card text-sm text-muted-foreground"
        style={{ height: PLACEHOLDER_HEIGHT }}
      >
        {t('chart.incomplete')}
      </div>
    );
  }

  const { spec } = parsed;
  const height = chartHeight(spec);
  // 설정에서 껐으면 지난 답의 차트도 표로 보인다.
  const canDraw = enabled && spec.drawable;
  const tableVisible = showTable || !canDraw;
  const table = <ChartTable spec={spec} />;
  const drawChart = (chartHeightPx: number) => (
    <ErrorBoundary fallback={table} resetKeys={[code]}>
      <Suspense fallback={<div style={{ height: chartHeightPx }} />}>
        <ChartCanvas spec={spec} height={chartHeightPx} />
      </Suspense>
    </ErrorBoundary>
  );

  return (
    <div
      ref={figureRef}
      role="group"
      aria-label={spec.title}
      className="not-prose my-3 rounded-xl border border-border bg-card p-4 text-card-foreground"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          {spec.title && <div className="text-sm font-semibold">{spec.title}</div>}
          {spec.unit && <div className="text-xs text-muted-foreground">{t('chart.unit', { unit: spec.unit })}</div>}
        </div>
        {canDraw && (
          <div className="flex shrink-0 items-center" data-figure-actions>
            <button
              type="button"
              onClick={() => setShowTable((visible) => !visible)}
              className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            >
              {showTable ? t('chart.showChart') : t('chart.showTable')}
            </button>
            {!showTable && (
              <FigureActions
                title={spec.title || t('chart.item')}
                targetRef={figureRef}
                renderExpanded={() => drawChart(Math.max(height, Math.round(window.innerHeight * EXPANDED_HEIGHT_RATIO)))}
              />
            )}
          </div>
        )}
      </div>
      {tableVisible ? table : drawChart(height)}
    </div>
  );
}
