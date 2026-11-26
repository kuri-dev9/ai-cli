import assert from 'node:assert/strict';

import { beforeEach, test, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import { SessionShareSection } from '@/modules/session-share';
import { buildShareUrl, resolveShareOrigin } from '@/modules/session-share/SessionShareSection';

/**
 * 세션 설정 안의 "외부 공유".
 *
 * 링크는 이 세션의 권한으로 만들어지고, 만들자마자 복사되며, 끊으면 목록에서
 * 사라진다. 열린 링크의 권한이 지금 세션 권한과 다르면 맞춘다.
 */

const state = vi.hoisted(() => ({
  shares: [] as Array<Record<string, unknown>>,
  lanBlocked: false,
}));

const calls = vi.hoisted(() => ({
  create: vi.fn(),
  revoke: vi.fn(),
  sync: vi.fn(),
  copy: vi.fn(),
  startTunnel: vi.fn(),
}));

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

vi.mock('@/shared/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/shared/api');
  return {
    ...actual,
    api: {
      user: {
        preferences: async () => jsonResponse({ preferences: {} }),
        savePreferences: async () => jsonResponse({}),
      },
      sessionShares: {
        list: async () => jsonResponse({
          shares: state.shares,
          lanHost: '192.168.25.77',
          lanBlocked: state.lanBlocked,
          tunnel: { state: 'off', url: null, error: null },
        }),
        startTunnel: async () => {
          calls.startTunnel();
          return jsonResponse({ tunnel: { state: 'on', url: 'https://abc-def.trycloudflare.com', error: null } });
        },
        stopTunnel: async () => jsonResponse({ tunnel: { state: 'off', url: null, error: null } }),
        create: async (body: Record<string, unknown>) => {
          calls.create(body);
          return jsonResponse({
            share: { id: 7, token: 'new-token', permissionMode: body.permissionMode, expiresAt: null, createdAt: '' },
          }, 201);
        },
        revoke: async (id: number) => {
          calls.revoke(id);
          return jsonResponse({ revoked: true });
        },
        syncPermission: async (sessionId: string, permissionMode: string) => {
          calls.sync(sessionId, permissionMode);
          return jsonResponse({ updated: 1 });
        },
      },
    },
  };
});

vi.mock('@/shared/utils', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/shared/utils');
  return {
    ...actual,
    copyTextToClipboard: async (text: string) => {
      calls.copy(text);
      return true;
    },
  };
});

beforeEach(() => {
  state.shares = [];
  state.lanBlocked = false;
  Object.values(calls).forEach((mock) => mock.mockClear());
  localStorage.clear();
});

const renderSection = (permissionMode = 'default') => render(React.createElement(SessionShareSection, {
  sessionId: 'session-1',
  permissionMode,
  permissionLabel: permissionMode,
}));

test('링크 주소는 외부 주소가 있으면 그쪽으로 만든다', () => {
  assert.equal(buildShareUrl('tok', '', 'http://localhost:18200'), 'http://localhost:18200/share/tok');
  assert.equal(buildShareUrl('tok', 'https://tunnel.example.com/', 'http://localhost:18200'), 'https://tunnel.example.com/share/tok');
});

test('localhost 로 연 화면이면 링크 기본 주소를 같은 망 주소로 바꾼다', () => {
  const local = { protocol: 'http:', hostname: 'localhost', port: '18200', origin: 'http://localhost:18200' };
  assert.equal(resolveShareOrigin(local, '192.168.25.77'), 'http://192.168.25.77:18200');
  assert.equal(resolveShareOrigin(local, null), 'http://localhost:18200');

  const remote = { protocol: 'https:', hostname: 'ai.example.com', port: '', origin: 'https://ai.example.com' };
  assert.equal(resolveShareOrigin(remote, '192.168.25.77'), 'https://ai.example.com');
});

test('같은 망 모드는 이 PC 의 LAN 주소로 링크를 만들고, 방화벽이 막으면 알린다', async () => {
  state.lanBlocked = true;
  renderSection('acceptEdits');
  await screen.findByText('열려 있는 링크가 없습니다.');
  await screen.findByText(/들어오는 연결 모두 차단/);

  fireEvent.click(screen.getByRole('button', { name: '링크 만들기' }));
  await waitFor(() => assert.deepEqual(calls.copy.mock.calls.at(-1), [`${window.location.protocol}//192.168.25.77${window.location.port ? `:${window.location.port}` : ''}/share/new-token`]));
});

test('바깥 모드는 터널을 켜기 전에는 링크를 만들지 않고, 켜면 터널 주소로 만든다', async () => {
  renderSection('acceptEdits');
  await screen.findByText('열려 있는 링크가 없습니다.');

  fireEvent.click(screen.getByRole('radio', { name: '바깥' }));
  assert.equal((screen.getByRole('button', { name: '링크 만들기' }) as HTMLButtonElement).disabled, true);

  fireEvent.click(screen.getByRole('button', { name: '터널 켜기' }));
  await screen.findByText('https://abc-def.trycloudflare.com');
  fireEvent.click(screen.getByRole('button', { name: '링크 만들기' }));
  await waitFor(() => assert.deepEqual(calls.copy.mock.calls.at(-1), ['https://abc-def.trycloudflare.com/share/new-token']));
});

test('바깥 링크는 기본이 읽기 전용·답변만이고, 고른 대로 만든다', async () => {
  renderSection('acceptEdits');
  await screen.findByText('열려 있는 링크가 없습니다.');

  fireEvent.click(screen.getByRole('radio', { name: '바깥' }));
  fireEvent.change(screen.getByLabelText('외부 주소 직접 입력 (선택)'), { target: { value: 'https://tunnel.example.com' } });
  assert.equal((screen.getByRole('checkbox', { name: /질문 받기/ }) as HTMLInputElement).checked, false);
  assert.equal((screen.getByRole('checkbox', { name: /답변만 보이기/ }) as HTMLInputElement).checked, true);

  fireEvent.click(screen.getByRole('button', { name: '링크 만들기' }));
  await waitFor(() => assert.equal(calls.create.mock.calls.length, 1));
  assert.equal(calls.create.mock.calls[0][0].allowQuestions, false);
  assert.equal(calls.create.mock.calls[0][0].answersOnly, true);

  fireEvent.click(screen.getByRole('checkbox', { name: /질문 받기/ }));
  fireEvent.click(screen.getByRole('button', { name: '링크 만들기' }));
  await waitFor(() => assert.equal(calls.create.mock.calls.length, 2));
  assert.equal(calls.create.mock.calls[1][0].allowQuestions, true);
});

test('같은 망 링크는 옵션 없이 예전처럼 만든다', async () => {
  renderSection('acceptEdits');
  await screen.findByText('열려 있는 링크가 없습니다.');

  fireEvent.click(screen.getByRole('button', { name: '링크 만들기' }));
  await waitFor(() => assert.equal(calls.create.mock.calls.length, 1));
  assert.equal('allowQuestions' in calls.create.mock.calls[0][0], false);
});

test('링크를 만들면 이 세션의 권한으로 만들고 바로 복사한다', async () => {
  renderSection('acceptEdits');
  await screen.findByText('열려 있는 링크가 없습니다.');

  fireEvent.click(screen.getByRole('radio', { name: '바깥' }));
  fireEvent.change(screen.getByLabelText('외부 주소 직접 입력 (선택)'), { target: { value: 'https://tunnel.example.com' } });
  fireEvent.change(screen.getByLabelText('유효 기간'), { target: { value: '168' } });
  fireEvent.click(screen.getByRole('button', { name: '링크 만들기' }));

  await waitFor(() => assert.equal(calls.create.mock.calls.length, 1));
  assert.deepEqual(calls.create.mock.calls[0][0], {
    sessionId: 'session-1',
    permissionMode: 'acceptEdits',
    expiresInHours: 168,
    allowQuestions: false,
    answersOnly: true,
  });
  await waitFor(() => assert.deepEqual(calls.copy.mock.calls.at(-1), ['https://tunnel.example.com/share/new-token']));
  await screen.findByRole('button', { name: '복사됨' });
});

test('묻기 권한이면 주인이 승인해야 한다고 알리고, 끊으면 목록에서 빠진다', async () => {
  state.shares = [{ id: 3, token: 'old-token', permissionMode: 'default', expiresAt: null, createdAt: '' }];
  renderSection('default');

  await screen.findByText('게스트가 도구를 쓰려 하면 이 브라우저에서 승인해야 진행됩니다.');
  await screen.findByText('기한 없음');

  fireEvent.click(screen.getByRole('button', { name: '끊기' }));
  await waitFor(() => assert.deepEqual(calls.revoke.mock.calls, [[3]]));
  await screen.findByText('열려 있는 링크가 없습니다.');
  // 권한이 같으면 맞출 것도 없다.
  assert.equal(calls.sync.mock.calls.length, 0);
});

test('열린 링크의 권한이 지금과 다르면 세션 권한으로 맞춘다', async () => {
  state.shares = [{ id: 3, token: 'old-token', permissionMode: 'default', expiresAt: null, createdAt: '' }];
  renderSection('bypassPermissions');

  await waitFor(() => assert.deepEqual(calls.sync.mock.calls, [['session-1', 'bypassPermissions']]));
  await screen.findByText(/승인 없이 실행합니다/);
});
