import { sessionPath } from '@/shared/hooks/useRoomIndex';

/**
 * 답변 일부를 인용해 다시 묻기.
 *
 * 인용은 입력창 글 안의 평범한 markdown `>` 블록이다. 따로 첨부로 들고 다니지
 * 않으니 초안 저장, 대기열, 예약 메시지, 모든 provider 가 손대지 않고 그대로
 * 실어 나르고, 에이전트도 여느 인용문처럼 읽는다.
 *
 * 새 세션으로 가져가는 인용은 마지막 줄에 원래 세션 링크를 단다. 출처를
 * 기록하는 것은 이 링크뿐이라 메시지 안에 있어야 새로고침이나 다른 기기에서도
 * 남는다.
 */

/** 출처 줄에 보여 줄 세션 제목의 최대 길이. 넘으면 말줄임표로 자른다. */
const MAX_SOURCE_TITLE_LENGTH = 60;

/** 출처 줄 머리표. 그 뒤에 원래 세션 링크가 온다. */
const ATTRIBUTION_MARK = '—';

/** 인용을 가져온 세션. 출처 줄을 만들 때 쓴다. */
type QuoteSource = {
  sessionId: string;
  /** 세션 제목. 없으면 부르는 쪽이 일반 이름을 넣는다. */
  title: string;
};

/** 세션 제목을 `[...]` 안 한 줄에 안전하게 들어가도록 다듬는다. */
function toLinkText(title: string): string {
  const singleLine = title.replace(/\s+/g, ' ').trim();
  const elided = singleLine.length > MAX_SOURCE_TITLE_LENGTH
    ? `${singleLine.slice(0, MAX_SOURCE_TITLE_LENGTH - 1).trimEnd()}…`
    : singleLine;
  return elided.replace(/[\\[\]]/g, '\\$&');
}

/**
 * 고른 글을 markdown 인용 블록으로 바꾼다.
 *
 * `source` 는 인용이 세션을 떠날 때(새 세션으로 가져갈 때)만 준다. 그때는
 * 마지막 줄이 원래 세션으로 돌아가는 링크가 된다.
 */
export function buildQuoteBlock(selectedText: string, source?: QuoteSource): string {
  const lines = selectedText
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.trimEnd());

  const quoted: string[] = [];
  for (const line of lines) {
    // 여러 블록에 걸친 선택은 빈 줄이 겹쳐 온다. 문단을 가르는 데는 하나면 된다.
    if (!line && quoted[quoted.length - 1] === '>') {
      continue;
    }
    // `>` 로 시작하는 줄(셸 프롬프트, diff)은 글이지 인용 속 인용이 아니다.
    // 그대로 두면 중첩 인용으로 그려져 아래 출처 줄과 떨어진다.
    quoted.push(line ? `> ${line.replace(/^( {0,3})>/, '$1\\>')}` : '>');
  }

  if (source) {
    // 따로 문단으로 두어 인용한 글과 구별되게 한다.
    quoted.push('>', `> ${ATTRIBUTION_MARK} [${toLinkText(source.title)}](${sessionPath(source.sessionId)})`);
  }

  return quoted.join('\n');
}

/**
 * 입력창에 이미 있는 글 아래에 인용을 붙이고, 그 아래 한 줄을 비워 둔다.
 * 앞이 아니라 뒤에 붙여야 여러 인용을 차례로 달 때 만든 순서가 유지된다.
 */
export function appendQuoteToDraft(draft: string, quoteBlock: string): string {
  const existing = draft.trimEnd();
  return `${existing ? `${existing}\n\n` : ''}${quoteBlock}\n\n`;
}
