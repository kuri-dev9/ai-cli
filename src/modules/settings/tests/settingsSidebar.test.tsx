import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import { test } from 'vitest';

import '@/modules/i18n';
import SettingsSidebar from '@/modules/settings/SettingsSidebar';
import { SETTINGS_MAIN_TABS } from '@/shared/constants';

test('쓰지 않는 탭은 설정 메뉴와 명령 팔레트 어디에도 나오지 않는다', () => {
  const { container } = render(<SettingsSidebar activeTab="agents" onChange={() => {}} />);
  const labels = [...container.querySelectorAll('nav button')].map((button) => button.textContent);
  assert.deepEqual(labels, ['에이전트', '스킬', '외관', 'Git', '사용량', '플러그인', '알림', '텔레그램', '외부 연결', '업데이트']);
  assert.ok(!SETTINGS_MAIN_TABS.some(({ id }) => ['api', 'voice', 'tasks', 'browser'].includes(id)));
});
