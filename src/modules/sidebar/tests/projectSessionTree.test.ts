import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { ProjectSession, SessionWithProvider } from '@/shared/types';
import { buildProjectSessionTree } from '@/modules/sidebar/utils/projectSessionTree';

const session = (id: string, forkedFromSessionId: string | null = null, extra: Partial<SessionWithProvider> = {}): SessionWithProvider => ({
  id, summary: id, __provider: 'claude', forkedFromSessionId, ...extra,
});

const shape = (rows: ReturnType<typeof buildProjectSessionTree>) => rows.map((row) => `${'-'.repeat(row.depth)}${row.session.id}`);

test('포크는 부모 아래에 붙고, 가족의 자리는 가장 최근 대화가 정한다', () => {
  // 최근순: child-b, other, root, child-a
  const rows = buildProjectSessionTree([
    session('child-b', 'root'),
    session('other'),
    session('root'),
    session('child-a', 'root'),
  ], 'p');

  assert.deepEqual(shape(rows), ['root', '-child-b', '-child-a', 'other']);
  assert.deepEqual(rows.map((row) => row.rootId), ['root', 'root', 'root', 'other']);
  assert.equal(rows[0].hasChildren, true);
  assert.equal(rows[1].isLastSibling, false);
  assert.equal(rows[2].isLastSibling, true);
});

test('페이지 밖 부모는 조상 정보로 채우고, provider 가 다르면 잇지 않는다', () => {
  const ancestor: ProjectSession = { id: 'off-page', summary: 'Off page', provider: 'claude', forkedFromSessionId: null };
  const rows = buildProjectSessionTree([
    session('leaf', 'off-page', { forkAncestors: [ancestor] }),
    session('codex-fork', 'off-page', { __provider: 'codex' }),
  ], 'p');

  assert.deepEqual(shape(rows), ['off-page', '-leaf', 'codex-fork']);
  assert.equal(rows[0].session.summary, 'Off page');
  assert.equal(rows[0].session.__projectId, 'p');
});

test('숨긴 대화(룸에 접힌 참가자)는 조상 정보로 되살리지 않는다', () => {
  const ancestor: ProjectSession = { id: 'participant', summary: 'p', provider: 'claude' };
  const rows = buildProjectSessionTree(
    [session('leaf', 'participant', { forkAncestors: [ancestor] })],
    'p',
    [],
    new Set(['participant']),
  );
  assert.deepEqual(shape(rows), ['leaf']);
});

test('고정은 가족 전체를 위로 올리되 부모·자식 관계는 그대로 둔다', () => {
  const rows = buildProjectSessionTree([
    session('newest'),
    session('child', 'old-root'),
    session('old-root'),
  ], 'p', ['child']);

  assert.deepEqual(shape(rows), ['old-root', '-child', 'newest']);
});

test('순환이 있어도 모든 대화를 한 번씩 남긴다', () => {
  const rows = buildProjectSessionTree([session('a', 'b'), session('b', 'a')], 'p');
  assert.deepEqual(rows.map((row) => row.session.id).sort(), ['a', 'b']);
  assert.equal(rows.filter((row) => row.depth === 0).length, 1);
});
