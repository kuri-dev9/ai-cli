import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceSidePanel from '@/modules/project-workspace/WorkspaceSidePanel';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

beforeEach(resetUserPreferences);

const panel = (panelId: string, isExpanded = false, onToggleExpand = () => {}) => (
  <WorkspaceSidePanel
    panelId={panelId}
    title="디자인"
    isHidden={false}
    isExpanded={isExpanded}
    onToggleExpand={onToggleExpand}
    onClose={() => {}}
    onBack={null}
  >
    내용
  </WorkspaceSidePanel>
);
const width = () => screen.getByTestId('workspace-side-panel').style.width;

test('폭은 화면마다 따로 기억한다', () => {
  writeUserPreference('sidePanelWidths', { files: 30 });
  const { rerender } = render(panel('plugin:MiriBoard'));
  assert.equal(width(), '50%');
  fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowLeft' });
  assert.equal(width(), '55%');
  assert.deepEqual(readUserPreference('sidePanelWidths', null), { files: 30, 'plugin:MiriBoard': 55 });

  rerender(panel('files'));
  assert.equal(width(), '30%');
});

test('크게 보면 경계선이 사라지고 폭을 정하지 않는다', () => {
  const onToggleExpand = vi.fn();
  const { rerender } = render(panel('files', false, onToggleExpand));
  fireEvent.click(screen.getByRole('button', { name: '크게 보기' }));
  assert.equal(onToggleExpand.mock.calls.length, 1);
  rerender(panel('files', true, onToggleExpand));
  assert.equal(width(), '');
  assert.equal(screen.queryByRole('separator'), null);
  assert.ok(screen.getByRole('button', { name: '원래 크기로' }));
});
