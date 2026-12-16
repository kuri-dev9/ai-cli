import type { ChartSpec } from '@/shared/types';

/** 이보다 많으면 색으로 구분되지 않는다. 차트 대신 표로 보인다. */
const MAX_SERIES = 8;
/** 조각이 이보다 많은 원 차트는 읽히지 않으므로 가로 막대로 바꾼다. */
const MAX_PIE_SLICES = 8;
const MAX_POINTS = 500;

type ParsedChart =
  | { status: 'ready'; spec: ChartSpec }
  /** 아직 쓰는 중이거나 쓰다 멈춘 JSON. */
  | { status: 'incomplete' }
  /** 끝까지 왔지만 차트로 읽을 수 없다. */
  | { status: 'invalid' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toText = (value: unknown): string | undefined => {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

/** `"1,200"` 처럼 글자로 온 수도 받는다. 수가 아니면 0 이 아니라 "값 없음"이다. */
const toValue = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/,/g, '').trim();
  const parsed = Number(cleaned);
  return cleaned && Number.isFinite(parsed) ? parsed : null;
};

/**
 * 쓰다 만 JSON 을 마지막으로 끝난 값까지 잘라 닫는다. 이미 끝난 JSON 이면 null.
 *
 * 쉼표나 닫는 괄호 앞까지만 믿는다. `12` 까지 온 수는 `1200` 의 앞부분일 수 있어
 * 그대로 그리면 틀린 값이 잠깐 보인다.
 */
function closePartialJson(source: string): string | null {
  const closers: string[] = [];
  let inString = false;
  let safeEnd = 0;
  let safeClosers = '';

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === '{' || char === '[') {
      closers.push(char === '{' ? '}' : ']');
    } else if (char === '}' || char === ']') {
      closers.pop();
      safeEnd = index + 1;
      safeClosers = [...closers].reverse().join('');
    } else if (char === ',') {
      safeEnd = index;
      safeClosers = [...closers].reverse().join('');
    }
  }

  if (!inString && closers.length === 0 && source.trim()) return null;
  return source.slice(0, safeEnd) + safeClosers;
}

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    return undefined;
  }
}

function toSpec(value: unknown): ChartSpec | null {
  if (!isRecord(value) || !Array.isArray(value.labels) || !Array.isArray(value.series)) return null;

  const { type } = value;
  if (type !== 'bar' && type !== 'line' && type !== 'area' && type !== 'pie') return null;

  const labels = value.labels.slice(0, MAX_POINTS).map((label) => toText(label) ?? '');
  const usedNames = new Set<string>();
  const series = value.series.filter(isRecord).flatMap((item, index) => {
    if (!Array.isArray(item.data)) return [];
    const data = item.data;
    // 이름이 차트 데이터의 키가 되므로 겹치면 한쪽 값이 사라진다.
    const base = toText(item.name) ?? String(index + 1);
    let name = base;
    for (let copy = 2; usedNames.has(name); copy += 1) name = `${base} (${copy})`;
    usedNames.add(name);
    return [{ name, data: labels.map((_, position) => toValue(data[position])) }];
  });

  if (labels.length === 0 || !series.some((item) => item.data.some((point) => point !== null))) return null;

  const spec: ChartSpec = {
    type,
    title: toText(value.title),
    unit: toText(value.unit),
    labels,
    series,
    stacked: value.stacked === true,
    horizontal: value.horizontal === true,
    drawable: series.length <= MAX_SERIES,
  };

  if (type === 'pie') {
    const isWhole = series.length === 1 && series[0].data.every((point) => point === null || point >= 0);
    if (!isWhole || labels.length > MAX_PIE_SLICES) {
      return { ...spec, type: 'bar', horizontal: series.length === 1 };
    }
  }
  return spec;
}

/** ```chart 블록의 본문을 읽는다. ChartBlock 이 쓴다. */
export function parseChartSpec(source: string): ParsedChart {
  const partial = closePartialJson(source);
  const spec = toSpec(parseJson(partial ?? source));
  if (spec) return { status: 'ready', spec };
  return { status: partial === null ? 'invalid' : 'incomplete' };
}
