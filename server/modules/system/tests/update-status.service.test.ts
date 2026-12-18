import assert from 'node:assert/strict';
import test from 'node:test';

import { compareVersions, createUpdateStatusService, parseChanges } from '../update-status.service.js';

const F = '\u001f';
const R = '\u001e';

type GitAnswers = Record<string, string | Error>;

function createService(answers: GitAnswers, options: { installed?: string; installMode?: 'git' | 'npm' } = {}) {
  const calls: string[] = [];
  let now = 1_000_000;
  const service = createUpdateStatusService({
    installMode: options.installMode ?? 'git',
    readInstalledVersion: () => options.installed ?? '1.39.38',
    runGit: async (args) => {
      calls.push(args[0] ?? '');
      const answer = answers[args[0] ?? ''];
      if (answer instanceof Error) throw answer;
      return answer ?? '';
    },
    now: () => now,
  });
  return { service, calls, advance: (ms: number) => { now += ms; } };
}

const LOG_OUTPUT = [
  `aaa111${F}chore(release): 1.40.0${F}2026-12-18T10:00:00+09:00${F}${R}`,
  `bbb222${F}feat: 설정에 업데이트 탭을 둔다${F}2026-12-18T09:00:00+09:00${F}본문 설명\n- 새 버전을 알린다\n  바뀐 내용도 보여 준다\n- 건너뛰기를 둔다\n\nCo-Authored-By: x${R}`,
].join('\n');

test('compareVersions 는 숫자 단위로 비교한다', () => {
  assert.ok(compareVersions('1.39.10', '1.39.9') > 0);
  assert.ok(compareVersions('1.39.9', '1.40.0') < 0);
  assert.equal(compareVersions('2.0.0', '2.0'), 0);
});

test('parseChanges 는 버전 커밋을 빼고 본문의 - 항목만 이어진 줄까지 설명으로 남긴다', () => {
  assert.deepEqual(parseChanges(LOG_OUTPUT), [{
    hash: 'bbb222',
    subject: 'feat: 설정에 업데이트 탭을 둔다',
    date: '2026-12-18T09:00:00+09:00',
    details: ['새 버전을 알린다 바뀐 내용도 보여 준다', '건너뛰기를 둔다'],
  }]);
});

test('저장소 버전이 더 높으면 새 버전과 바뀐 내용을 알린다', async () => {
  const { service } = createService({
    fetch: '',
    show: JSON.stringify({ version: '1.40.0' }),
    'rev-list': '2\n',
    log: LOG_OUTPUT,
  });

  const status = await service.readStatus();

  assert.equal(status.supported, true);
  assert.equal(status.installedVersion, '1.39.38');
  assert.equal(status.latestVersion, '1.40.0');
  assert.equal(status.updateAvailable, true);
  assert.equal(status.behindCount, 2);
  assert.equal(status.changes.length, 1);
  assert.equal(status.error, null);
});

test('같은 버전이면 업데이트를 권하지 않고 커밋도 읽지 않는다', async () => {
  const { service, calls } = createService({ show: JSON.stringify({ version: '1.39.38' }), 'rev-list': '0' });

  const status = await service.readStatus();

  assert.equal(status.updateAvailable, false);
  assert.deepEqual(status.changes, []);
  assert.ok(!calls.includes('log'));
});

test('최근 결과는 다시 쓰고, refresh 나 시간이 지나면 다시 받는다', async () => {
  const { service, calls, advance } = createService({ show: JSON.stringify({ version: '1.39.38' }), 'rev-list': '0' });

  await service.readStatus();
  await service.readStatus();
  assert.equal(calls.filter((call) => call === 'fetch').length, 1);

  await service.readStatus({ refresh: true });
  assert.equal(calls.filter((call) => call === 'fetch').length, 2);

  advance(11 * 60 * 1000);
  await service.readStatus();
  assert.equal(calls.filter((call) => call === 'fetch').length, 3);
});

test('저장소를 받지 못하면 오류를 담아 돌려준다', async () => {
  const { service } = createService({ fetch: new Error('Could not resolve host: github.com') });

  const status = await service.readStatus();

  assert.equal(status.updateAvailable, false);
  assert.equal(status.error, 'Could not resolve host: github.com');
});

test('git 으로 설치하지 않았으면 확인하지 않는다', async () => {
  const { service, calls } = createService({}, { installMode: 'npm' });

  const status = await service.readStatus();

  assert.equal(status.supported, false);
  assert.deepEqual(calls, []);
});
