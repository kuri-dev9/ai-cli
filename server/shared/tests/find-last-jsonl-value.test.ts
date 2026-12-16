import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { findLastJsonlValue } from '@/shared/utils.js';

const pickName = (entry: unknown) => (entry as { name?: string }).name;
const padding = `${JSON.stringify({ text: '가'.repeat(1000) })}\n`.repeat(2000); // 약 6MB

const withFile = async (content: string, run: (filePath: string) => Promise<void>) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'jsonl-tail-'));
  try {
    const filePath = path.join(directory, 'a.jsonl');
    await writeFile(filePath, content);
    await run(filePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

test('큰 파일은 끝만 읽고 마지막 값을 찾는다', async () => {
  let visited = 0;
  await withFile(`{"name":"옛것"}\n${padding}{"name":"중간"}\n{"name":"최신"}\n{"name":"쓰는 중`, async (filePath) => {
    assert.equal(await findLastJsonlValue(filePath, (entry) => { visited += 1; return pickName(entry); }), '최신');
  });
  assert.equal(visited, 1);
});

test('끝부분에 없으면 앞까지 찾는다', async () => {
  await withFile(`{"name":"처음"}\n${padding}`, async (filePath) => {
    assert.equal(await findLastJsonlValue(filePath, pickName), '처음');
  });
});

test('작은 파일과 없는 값', async () => {
  await withFile('{"name":"하나"}\r\n\r\n', async (filePath) => {
    assert.equal(await findLastJsonlValue(filePath, pickName), '하나');
    assert.equal(await findLastJsonlValue(filePath, () => null), null);
  });
});
