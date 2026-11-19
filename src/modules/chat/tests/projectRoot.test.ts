import assert from 'node:assert/strict';

import { test } from 'vitest';

import { resolveAgainstProject } from '@/modules/chat/transcript/projectRoot';

test('상대 경로만 프로젝트 폴더에 붙이고 절대 경로는 그대로 둔다', () => {
  const root = '/Users/me/proj/SoriForge/';
  assert.equal(resolveAgainstProject(root, 'tracks/a.flac'), '/Users/me/proj/SoriForge/tracks/a.flac');
  assert.equal(resolveAgainstProject(root, './tracks/a.flac'), '/Users/me/proj/SoriForge/tracks/a.flac');
  assert.equal(resolveAgainstProject(root, '/tmp/a.flac'), '/tmp/a.flac');
  assert.equal(resolveAgainstProject(root, '~/Music/a.flac'), '~/Music/a.flac');
  assert.equal(resolveAgainstProject('C:\\work\\sf', 'tracks\\a.flac'), 'C:\\work\\sf\\tracks\\a.flac');
  assert.equal(resolveAgainstProject(root, 'C:\\a.flac'), 'C:\\a.flac');
  assert.equal(resolveAgainstProject(null, 'tracks/a.flac'), 'tracks/a.flac');
});
