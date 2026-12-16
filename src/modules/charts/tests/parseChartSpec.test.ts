import assert from 'node:assert/strict';

import { test } from 'vitest';

import { parseChartSpec } from '@/modules/charts/utils/parseChartSpec';

const ready = (source: string) => {
  const parsed = parseChartSpec(source);
  assert.equal(parsed.status, 'ready');
  return (parsed as Extract<typeof parsed, { status: 'ready' }>).spec;
};

const FULL = '{"type":"bar","title":"매출","labels":["1월","2월"],"series":[{"name":"A","data":[1200,3400]}]}';

test('쓰는 중에는 끝난 값까지만 읽고, 쓰다 만 수를 값으로 보지 않는다', () => {
  const upTo = (marker: string) => FULL.slice(0, FULL.indexOf(marker) + marker.length);

  assert.equal(parseChartSpec('').status, 'incomplete');
  assert.equal(parseChartSpec(upTo('"title":"매')).status, 'incomplete');
  assert.equal(parseChartSpec(upTo('[12')).status, 'incomplete');
  assert.deepEqual(ready(upTo('1200,34')).series[0].data, [1200, null]);
  assert.deepEqual(ready(FULL).series[0].data, [1200, 3400]);
});

test('어디서 끊겨도 예외를 던지거나 틀린 값을 내지 않는다', () => {
  for (let end = 0; end < FULL.length; end += 1) {
    const parsed = parseChartSpec(FULL.slice(0, end));
    assert.notEqual(parsed.status, 'invalid');
    if (parsed.status === 'ready') {
      for (const value of parsed.spec.series[0].data) assert.ok(value === null || value === 1200 || value === 3400);
    }
  }
});

test('끝난 JSON 이 차트가 아니면 invalid 다', () => {
  assert.equal(parseChartSpec('{"type":"gauge","labels":["a"],"series":[{"data":[1]}]}').status, 'invalid');
  assert.equal(parseChartSpec('{"type":"bar","labels":["a"],"series":[{"data":["없음"]}]}').status, 'invalid');
  assert.equal(parseChartSpec('그냥 글').status, 'invalid');
});

test('글자로 온 수를 읽고, 모자란 값은 0 이 아니라 null 로 둔다', () => {
  const spec = ready('{"type":"line","labels":[2024,2025,2026],"series":[{"name":"A","data":["1,200",null]}]}');
  assert.deepEqual(spec.labels, ['2024', '2025', '2026']);
  assert.deepEqual(spec.series[0].data, [1200, null, null]);
});

test('계열 이름이 겹쳐도 값이 사라지지 않는다', () => {
  const spec = ready('{"type":"bar","labels":["a"],"series":[{"name":"A","data":[1]},{"name":"A","data":[2]}]}');
  assert.deepEqual(spec.series.map((item) => item.name), ['A', 'A (2)']);
});

test('원으로 그릴 수 없는 값은 막대로 바꾼다', () => {
  assert.equal(ready('{"type":"pie","labels":["a","b"],"series":[{"data":[1,2]}]}').type, 'pie');
  assert.equal(ready('{"type":"pie","labels":["a","b"],"series":[{"data":[1,-2]}]}').type, 'bar');
  const many = JSON.stringify({ type: 'pie', labels: Array.from({ length: 12 }, (_, i) => `${i}`), series: [{ data: Array(12).fill(1) }] });
  assert.equal(ready(many).type, 'bar');
});

test('계열이 너무 많으면 표로만 보인다', () => {
  const series = Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, data: [i] }));
  assert.equal(ready(JSON.stringify({ type: 'bar', labels: ['a'], series })).drawable, false);
});
