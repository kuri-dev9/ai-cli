import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceTabs from '@/modules/project-workspace/WorkspaceTabs';
import type { AppTab } from '@/shared/types';
import { resetUserPreferences } from '@/shared/userSettings';
import { setTabPinned } from '@/shared/workspaceTabs';

vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({ plugins: [{ name: 'MiriBoard', displayName: '디자인', enabled: true, icon: '' }] }),
  PluginIcon: () => null,
}));

beforeEach(resetUserPreferences);

const show = (props: { activeTab?: AppTab; sidePanel?: AppTab | null } = {}) => {
  const setActiveTab = vi.fn();
  render(
    <WorkspaceTabs
      activeTab={props.activeTab ?? 'chat'}
      setActiveTab={setActiveTab}
      sidePanel={props.sidePanel}
      shouldShowTasksTab={false}
      shouldShowBrowserTab={false}
    />,
  );
  return setActiveTab;
};
const tabNames = () => screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'));

test('처음에는 채팅과 플러그인만 보이고 나머지는 더 보기 안에 있다', () => {
  const setActiveTab = show();
  assert.deepEqual(tabNames(), ['채팅', '디자인']);
  assert.ok(screen.getByText('플러그인'));

  fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
  assert.deepEqual(screen.getAllByRole('menuitem').map((item) => item.textContent), ['Shell', '파일', '소스 관리']);
  fireEvent.click(screen.getByRole('menuitem', { name: '파일' }));
  assert.deepEqual(setActiveTab.mock.calls, [['files']]);
});

test('열려 있는 화면은 꺼내 두지 않았어도 탭으로 보인다', () => {
  show({ activeTab: 'shell', sidePanel: 'git' });
  assert.deepEqual(tabNames(), ['채팅', 'Shell', '소스 관리', '디자인']);
});

test('모두 꺼내 두면 더 보기 단추가 없다', () => {
  for (const id of ['git', 'shell', 'files'] as const) setTabPinned(id, true);
  show();
  assert.deepEqual(tabNames(), ['채팅', 'Shell', '파일', '소스 관리', '디자인']);
  assert.equal(screen.queryByRole('button', { name: '더 보기' }), null);
});

test('다른 곳이 스크롤돼도 메뉴는 닫히지 않는다', () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
  const transcript = document.body.appendChild(document.createElement('div'));
  fireEvent.scroll(transcript);
  assert.equal(screen.getAllByRole('menuitem').length, 3);
  fireEvent.scroll(document);
  assert.equal(screen.queryByRole('menuitem'), null);
  transcript.remove();
});
