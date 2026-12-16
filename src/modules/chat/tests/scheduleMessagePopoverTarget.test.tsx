import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ScheduleMessagePopover } from '@/modules/chat/composer/ScheduleMessagePopover';
import { i18n } from '@/modules/i18n';
import { api } from '@/shared/api';
import type { SignalTarget } from '@/shared/types';

const initialLanguage = i18n.language;
beforeAll(async () => {
  await i18n.changeLanguage('ko');
  await i18n.loadNamespaces('chat');
});
afterAll(async () => {
  await i18n.changeLanguage(initialLanguage);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const target = (sessionId: string, title: string, projectPath: string, extra: Partial<SignalTarget> = {}): SignalTarget => ({
  sessionId,
  shortId: sessionId.slice(-8),
  title,
  projectName: projectPath.split('/').pop() ?? '',
  projectLabel: projectPath.split('/').pop() ?? '',
  projectPath,
  provider: 'claude',
  isRoom: false,
  ...extra,
});

describe('ScheduleMessagePopover 받을 대화 고르기', () => {
  it('다른 대화를 골라 지금 보내면 그 대화 id 가 실린다', async () => {
    vi.spyOn(api.scheduledMessages, 'targets').mockResolvedValue(new Response(JSON.stringify({
      data: [
        target('source-0000aaaa', '지금 대화', '/work/alpha'),
        target('other-0000bbbb', '빌드봇', '/work/beta'),
        target('room-0000cccc', '팀 룸', '/work/alpha', { isRoom: true }),
      ],
    })));
    const onSchedule = vi.fn();
    render(<ScheduleMessagePopover disabled={false} onSchedule={onSchedule} sourceSessionId="source-0000aaaa" />);

    fireEvent.click(screen.getByRole('button', { name: '이 메시지 예약' }));
    fireEvent.click(screen.getByText('다른 대화로 보내려면 누르세요'));
    // 지금 대화는 목록에 다시 나오지 않는다.
    await waitFor(() => expect(screen.getByText('beta · 빌드봇')).toBeTruthy());
    expect(screen.getByText('alpha · 팀 룸')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('제목·프로젝트·#번호로 찾기'), { target: { value: 'beta' } });
    expect(screen.queryByText('alpha · 팀 룸')).toBeNull();
    fireEvent.click(screen.getByText('beta · 빌드봇'));
    fireEvent.click(screen.getByText('지금 보내기'));

    expect(onSchedule).toHaveBeenCalledTimes(1);
    expect(onSchedule.mock.calls[0][1]).toBe('other-0000bbbb');
  });

  it('지금 대화를 주지 않으면(룸) 고르기를 보이지 않고, 이 대화로만 예약한다', () => {
    const onSchedule = vi.fn();
    render(<ScheduleMessagePopover disabled={false} onSchedule={onSchedule} />);
    fireEvent.click(screen.getByRole('button', { name: '이 메시지 예약' }));
    expect(screen.queryByText('보낼 대화')).toBeNull();
    expect(screen.queryByText('지금 보내기')).toBeNull();
    fireEvent.click(screen.getByText('15분 후'));
    expect(onSchedule.mock.calls[0][1]).toBeNull();
  });
});
