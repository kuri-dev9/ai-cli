import assert from 'node:assert/strict';

import { render, screen } from '@testing-library/react';
import { test } from 'vitest';

import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { parseReceivedMessage } from '@/modules/chat/utils/receivedMessage';

const REPLY = '[회신] "test"(프로젝트 SosikForge, #dbb4804e) 가 맡긴 일을 마치고 답했습니다.\n\n본문\n\n## 제목';

test('서버가 붙인 머리말에서 보낸 대화와 본문을 나눈다', () => {
  assert.deepEqual(parseReceivedMessage(REPLY), { kind: 'reply', title: 'test', project: 'SosikForge', address: 'dbb4804e', problem: undefined, body: '본문\n\n## 제목' });
  assert.equal(parseReceivedMessage('[회신] "a (b)"(#12ab34cd) 가 맡긴 일을 하다가 오류로 끝났습니다.\n\n(남긴 답이 없습니다.)')?.problem, 'failed');
  const signal = parseReceivedMessage('[신호] 사용자가 룸 "방 "1""(프로젝트 p, #12ab34cd)에서 보냈습니다. 이 일을 마치면 "@#12ab34cd 결과" 로 쓰세요.\n\n확인해줘');
  assert.deepEqual([signal?.kind, signal?.title, signal?.body], ['signal', '방 "1"', '확인해줘']);
  assert.equal(parseReceivedMessage('[신호 실패] "@로이" 로 보낸 신호가 가지 않았습니다. 없는 대화\n맞는 대화가 없습니다.')?.title, '@로이');
});

test('사용자가 직접 쓴 글은 그대로 사용자 글이다', () => {
  for (const content of ['[회신] 이거 왜 이래?', '안녕\n[회신] "a"(#12ab34cd) 가 맡긴 일을 마치고 답했습니다.\n\nb', '[신호] 테스트']) {
    assert.equal(parseReceivedMessage(content), null);
  }
});

test('다른 대화에서 온 글은 오른쪽 말풍선이 아니라 보낸 대화 이름이 붙은 카드로 그린다', () => {
  const { container } = render(
    <MessageComponent message={{ type: 'user', content: REPLY, timestamp: '2026-12-16T05:00:00Z' }} prevMessage={null} createDiff={() => []} provider="claude" />,
  );
  assert.ok(screen.getByText('test').closest('section'));
  assert.ok(screen.getByText('#dbb4804e'));
  assert.ok(!container.querySelector('.chat-message.user'));
  assert.ok(!container.textContent?.includes('[회신]'));
});
