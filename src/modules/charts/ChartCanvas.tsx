import { useMemo } from 'react';
import { AreaChart, BarChart, LineChart, PieChart } from '@openuidev/react-ui/Charts';
import type { ChartData } from '@openuidev/react-ui/Charts';
import '@openuidev/react-ui/styles/charts.css';
import '@openuidev/react-ui/styles/button.css';
import '@openuidev/react-ui/styles/iconButton.css';

import '@/modules/charts/chartTheme.css';
import { useTheme } from '@/shared/context/ThemeContext';
import type { ChartSpec } from '@/shared/types';

/**
 * 계열 색. 순서가 곧 색각 이상에서의 구분을 보장하므로 바꾸지 않는다. 두 벌 모두
 * 앱의 카드 색(라이트 #F6F4EF, 다크 #262624) 위에서 검증했다.
 */
const LIGHT_PALETTE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const DARK_PALETTE = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

/** 막대가 이보다 많으면 폭에 욱여넣지 않고 가로로 스크롤한다. */
const MAX_FITTED_BARS = 16;

const CATEGORY_KEY = '__label';

/**
 * OpenUI 는 팔레트를 명도 단계로 보고 가운데부터 나눠 준다. 짝수 개일 때(2개 제외)
 * 한 칸 밀리므로, 나눠 준 결과가 우리 순서가 되도록 미리 한 칸 돌려 놓는다.
 */
const paletteFor = (palette: string[], count: number): string[] => {
  const used = palette.slice(0, Math.max(count, 1));
  return count > 2 && count % 2 === 0 ? [used[count - 1], ...used.slice(0, -1)] : used;
};

type ChartCanvasProps = {
  spec: ChartSpec;
  height: number;
};

/**
 * OpenUI 차트 컴포넌트로 그린다. charts 모듈의 ChartBlock 이 처음 차트를 만났을 때만
 * 불러온다 — 라이브러리와 그 CSS 가 첫 화면에 실리지 않게 하려는 것이다.
 */
export default function ChartCanvas({ spec, height }: ChartCanvasProps) {
  const { isDarkMode } = useTheme();
  const data = useMemo<ChartData>(
    () => spec.labels.map((label, index) => ({
      [CATEGORY_KEY]: label,
      ...Object.fromEntries(spec.series.map((item) => [item.name, item.data[index]])),
    })),
    [spec],
  );
  const colorCount = spec.type === 'pie' ? spec.labels.length : spec.series.length;
  const customPalette = useMemo(
    () => paletteFor(isDarkMode ? DARK_PALETTE : LIGHT_PALETTE, colorCount),
    [isDarkMode, colorCount],
  );

  if (spec.type === 'pie') {
    return (
      <PieChart
        data={data}
        categoryKey={CATEGORY_KEY}
        dataKey={spec.series[0].name}
        customPalette={customPalette}
        variant="pie"
      />
    );
  }

  const common = {
    data,
    categoryKey: CATEGORY_KEY,
    customPalette,
    height,
    // 계열이 하나면 제목이 이름을 대신한다.
    legend: spec.series.length > 1,
    // 추이는 한눈에 다 보여야 하므로 좁은 화면에서도 자르지 않고 폭에 맞춘다.
    condensed: spec.type !== 'bar' || spec.labels.length * (spec.stacked ? 1 : spec.series.length) <= MAX_FITTED_BARS,
    tickVariant: 'angled' as const,
  };
  if (spec.type === 'line') {
    // 곡선으로 이으면 없는 값이 있는 것처럼 보인다.
    return <LineChart {...common} variant="linear" showDots={spec.labels.length <= 24} crosshair />;
  }
  if (spec.type === 'area') {
    return <AreaChart {...common} variant="linear" crosshair />;
  }
  return (
    <BarChart
      {...common}
      variant={spec.stacked ? 'stacked' : 'grouped'}
      orientation={spec.horizontal ? 'horizontal' : 'vertical'}
      maxBarWidth={48}
      internalLine={false}
    />
  );
}
