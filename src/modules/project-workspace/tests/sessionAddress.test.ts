import { describe, expect, it } from 'vitest';

import { sessionAddress } from '@/modules/project-workspace/WorkspaceTitle';

describe('sessionAddress', () => {
  it('서버의 짧은 번호와 같은 규칙으로 id 뒤쪽 8자리를 쓴다', () => {
    expect(sessionAddress('4cf51c92-ef30-4807-a0ab-b550070fae16')).toBe('#070fae16');
    expect(sessionAddress('01A259F0-4016-7061-A434-620924ECA398')).toBe('#24eca398');
  });
});
