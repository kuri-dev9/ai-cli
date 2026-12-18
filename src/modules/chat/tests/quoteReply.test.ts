import { describe, expect, it } from 'vitest';

import { appendQuoteToDraft, buildQuoteBlock } from '@/modules/chat/utils/quoteReply';

/**
 * 인용은 입력창 글 안의 markdown `>` 블록이다. 모양이 조금만 틀어져도 에이전트가
 * 읽는 글이나 다음 인용과의 경계가 망가지므로 만들어지는 글자를 그대로 본다.
 */
describe('buildQuoteBlock', () => {
  it('줄마다 "> " 를 붙이고 앞뒤 공백과 줄 끝 공백을 지운다', () => {
    expect(buildQuoteBlock('  첫 줄   \r\n둘째 줄\n')).toBe('> 첫 줄\n> 둘째 줄');
  });

  it('겹친 빈 줄은 ">" 한 줄로 줄인다', () => {
    expect(buildQuoteBlock('문단 하나\n\n\n\n문단 둘')).toBe('> 문단 하나\n>\n> 문단 둘');
  });

  it('">" 로 시작하는 줄은 중첩 인용이 되지 않게 이스케이프한다', () => {
    expect(buildQuoteBlock('> ls\n  > diff')).toBe('> \\> ls\n>   \\> diff');
  });

  it('출처가 있으면 빈 인용 줄 뒤에 세션 링크를 단다', () => {
    expect(buildQuoteBlock('답', { sessionId: 'abc-1', title: '설계 [초안]' }))
      .toBe('> 답\n>\n> — [설계 \\[초안\\]](/session/abc-1)');
  });

  it('긴 세션 제목은 60자에서 말줄임표로 자른다', () => {
    const block = buildQuoteBlock('답', { sessionId: 's', title: 'a'.repeat(80) });
    const linkText = block.match(/\[(.*)\]/)?.[1] ?? '';
    expect(linkText).toHaveLength(60);
    expect(linkText.endsWith('…')).toBe(true);
  });

  it('출처가 없으면 링크 줄을 달지 않는다', () => {
    expect(buildQuoteBlock('답')).toBe('> 답');
  });
});

describe('appendQuoteToDraft', () => {
  it('빈 입력창에는 인용과 빈 줄만 둔다', () => {
    expect(appendQuoteToDraft('', '> 인용')).toBe('> 인용\n\n');
  });

  it('쓰던 글 아래에 붙여 인용 순서를 지킨다', () => {
    const once = appendQuoteToDraft('', '> 첫째');
    expect(appendQuoteToDraft(`${once}메모\n\n`, '> 둘째')).toBe('> 첫째\n\n메모\n\n> 둘째\n\n');
  });
});
