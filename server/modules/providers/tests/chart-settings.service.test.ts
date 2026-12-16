import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, userDb, userPreferencesDb } from '@/modules/database/index.js';
import { readChartPrompt } from '@/modules/providers/services/chart-settings.service.js';
import { buildChartPrompt } from '@/shared/schedule-time.js';

test('저장된 차트 설정에 맞는 안내를 고르고, 없으면 켜짐·보통이다', async () => {
  const previousPath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'chart-settings-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  // 빈 파일을 먼저 둔다. 없으면 저장소의 옛 DB 를 복사해 와 테스트가 그 내용에 기댄다.
  await writeFile(process.env.DATABASE_PATH, '');
  try {
    await initializeDatabase();
    const userId = Number(userDb.createUser('chart-user', 'hash').id);
    const save = (chartSettings: unknown) => userPreferencesDb.savePreferences(userId, { chartSettings });

    assert.equal(readChartPrompt(null), buildChartPrompt('normal'));
    assert.equal(readChartPrompt(userId), buildChartPrompt('normal'));

    save({ enabled: true, frequency: 'more' });
    assert.equal(readChartPrompt(userId), buildChartPrompt('more'));
    // 웹소켓은 id 를 글자로 넘기기도 한다.
    assert.equal(readChartPrompt(String(userId)), buildChartPrompt('more'));

    save({ enabled: false, frequency: 'more' });
    assert.equal(readChartPrompt(userId), buildChartPrompt('off'));

    save('깨진 값');
    assert.equal(readChartPrompt(userId), buildChartPrompt('normal'));
  } finally {
    closeConnection();
    if (previousPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('꺼진 안내에는 차트 쓰는 법이 들어가지 않는다', () => {
  assert.ok(!buildChartPrompt('off').includes('"series"'));
  for (const usage of ['less', 'normal', 'more'] as const) {
    assert.ok(buildChartPrompt(usage).includes('"series"'));
  }
});
