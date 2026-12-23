import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { useMovedMessageCut } from '@/modules/chat/hooks/useMovedMessageCut';
import ForwardMessageModal from '@/modules/chat/modals/ForwardMessageModal';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { i18n } from '@/modules/i18n';
import { api } from '@/shared/api';
import type { ChatMessage, SignalTarget } from '@/shared/types';

const initialLanguage = i18n.language;
beforeAll(async () => {
  await i18n.changeLanguage('ko');
  await i18n.loadNamespaces('chat');
});
afterAll(async () => { await i18n.changeLanguage(initialLanguage); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

const target = (sessionId: string, title: string): SignalTarget => ({
  sessionId, shortId: sessionId.slice(-8), title, projectName: 'beta', projectLabel: 'beta', projectPath: '/work/beta', provider: 'claude', isRoom: false,
});
const user = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ type: 'user', content, timestamp: '2026-12-21T01:00:00Z', ...extra });
const stored = { path: '/assets/a.png', name: 'a.png', mimeType: 'image/png', size: 10 };

const mockTargets = () => vi.spyOn(api.scheduledMessages, 'targets')
  .mockImplementation(async () => new Response(JSON.stringify({ data: [target('source', '지금 대화'), target('other', '빌드봇')] })));

const pickAndSend = async () => {
  fireEvent.click(await screen.findByText('beta · 빌드봇'));
  fireEvent.click(screen.getByRole('button', { name: '보내기' }));
};

describe('ForwardMessageModal', () => {
  it('글과 그림을 받는 대화의 권한과 함께 보내고, 그 뒤에 원래 대화에서 뺀다', async () => {
    mockTargets();
    localStorage.setItem('permissionMode-other', 'plan');
    const forward = vi.spyOn(api.scheduledMessages, 'forward').mockResolvedValue(new Response('{}'));
    const onRemove = vi.fn();
    const onOpen = vi.fn();
    const message = user('이 화면 고쳐줘', { images: [stored] });
    render(<ForwardMessageModal message={message} sourceSessionId="source" onClose={vi.fn()} onOpenTarget={onOpen} onRemoveFromSource={onRemove} />);

    await pickAndSend();
    fireEvent.click(await screen.findByRole('button', { name: '그 대화 열기' }));

    expect(forward).toHaveBeenCalledWith({ sessionId: 'other', content: '이 화면 고쳐줘', attachments: [stored], permissionMode: 'plan' });
    expect(onRemove).toHaveBeenCalledWith(message);
    expect(onOpen).toHaveBeenCalledWith('other');
  });

  it('경로 없이 남은 그림은 먼저 올린다', async () => {
    mockTargets();
    const upload = vi.spyOn(api.assets, 'uploadFiles').mockResolvedValue(new Response(JSON.stringify({ attachments: [stored] })));
    const forward = vi.spyOn(api.scheduledMessages, 'forward').mockResolvedValue(new Response('{}'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('png', { headers: { 'content-type': 'image/png' } }));
    render(<ForwardMessageModal message={user('', { images: [{ data: 'data:image/png;base64,AAAA', name: 'a.png' }] })} sourceSessionId="source" onClose={vi.fn()} />);

    await pickAndSend();
    await waitFor(() => expect(forward).toHaveBeenCalled());
    expect(upload).toHaveBeenCalledTimes(1);
    expect(forward.mock.calls[0][0].attachments).toEqual([stored]);
  });

  it('보내지 못하면 원래 대화를 건드리지 않는다', async () => {
    mockTargets();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(api.scheduledMessages, 'forward').mockResolvedValue(new Response('{}', { status: 400 }));
    const onRemove = vi.fn();
    render(<ForwardMessageModal message={user('x')} sourceSessionId="source" onClose={vi.fn()} onRemoveFromSource={onRemove} />);

    await pickAndSend();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(onRemove).not.toHaveBeenCalled();
  });
});

describe('다른 대화로 보내기 단추', () => {
  it.each([['글', '안녕'], ['그림만 있는 글', '']])('%s 에 보인다', (_name, content) => {
    const onForward = vi.fn();
    const message = user(content, { images: [stored] });
    render(<MessageComponent message={message} prevMessage={null} createDiff={() => []} provider="claude" selectedProject={null} onForwardMessage={onForward} />);
    fireEvent.click(screen.getByRole('button', { name: '다른 대화로 보내기' }));
    expect(onForward).toHaveBeenCalledWith(message);
  });
});

describe('useMovedMessageCut', () => {
  const setup = (sessionId: string, chatMessages: ChatMessage[], isProcessing: boolean) => {
    const armCut = vi.fn();
    const view = renderHook((props) => useMovedMessageCut({ ...props, editingAnchorId: null, armCut }), {
      initialProps: { sessionId, chatMessages, isProcessing },
    });
    return { armCut, view };
  };

  it('실행이 멈추고 번호가 생긴 뒤에, 그 대화에서만 건다', () => {
    const sent = user('잘못 보낸 글');
    const { armCut, view } = setup('s1', [sent], true);
    act(() => view.result.current.cutMovedMessage(sent));
    expect(armCut).not.toHaveBeenCalled();

    const saved = [user('잘못 보낸 글', { transcriptAnchorId: 'a1' })];
    view.rerender({ sessionId: 's2', chatMessages: saved, isProcessing: false });
    expect(armCut).not.toHaveBeenCalled();
    view.rerender({ sessionId: 's1', chatMessages: saved, isProcessing: false });
    expect(armCut).toHaveBeenCalledWith('a1');
    act(() => view.result.current.forgetMovedMessage());
  });

  it('그 뒤에 다른 글을 보냈으면 걸지 않는다', () => {
    const moved = user('옮긴 글', { transcriptAnchorId: 'a1' });
    const { armCut, view } = setup('s3', [moved, user('다음 글', { transcriptAnchorId: 'a2' })], false);
    act(() => view.result.current.cutMovedMessage(moved));
    expect(armCut).not.toHaveBeenCalled();
  });
});
