import assert from 'node:assert/strict';
import test from 'node:test';

import { secretsMatch } from '@/shared/utils.js';

test('정확히 같은 비밀값만 맞는다', () => {
  assert.equal(secretsMatch('s3cret-key', 's3cret-key'), true);
  assert.equal(secretsMatch('s3cret-kez', 's3cret-key'), false);
});

test('앞부분만 같거나 더 긴 값은 길이와 상관없이 맞지 않는다', () => {
  assert.equal(secretsMatch('s3cret', 's3cret-key'), false);
  assert.equal(secretsMatch('s3cret-key-extra', 's3cret-key'), false);
  assert.equal(secretsMatch('', 's3cret-key'), false);
});

test('없거나 문자열이 아닌 값은 맞지 않는다', () => {
  assert.equal(secretsMatch(undefined, 's3cret-key'), false);
  assert.equal(secretsMatch(['s3cret-key'], 's3cret-key'), false);
});
