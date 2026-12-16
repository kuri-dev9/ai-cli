/** 사용자가 쓴 것이 아니라 다른 대화에서 온 글. */
export type ReceivedMessage = {
  /** reply: 맡긴 일의 답, signal: 맡긴 일, undelivered: 내가 보낸 신호가 가지 못했다는 알림. */
  kind: 'reply' | 'signal' | 'undelivered';
  /** 보낸 대화의 제목. undelivered 면 보내려던 대상. */
  title: string;
  project?: string;
  /** 보낸 대화의 짧은 주소. 색을 고르는 데도 쓴다. */
  address?: string;
  /** 회신이 제대로 끝난 답이 아닐 때. */
  problem?: 'aborted' | 'failed';
  /** 머리말을 뺀 본문. */
  body: string;
};

// 머리말은 서버의 session-signals.service.ts 가 붙인다. 거기 문구를 바꾸면 여기도 맞춘다.
const SENDER = String.raw`"(.*)"\((?:프로젝트 (.*), )?#([0-9a-zA-Z-]+)\)`;
const REPLY = new RegExp(String.raw`^\[회신\] ${SENDER} 가 (맡긴 일을 .*)\n\n`);
const SIGNAL = new RegExp(String.raw`^\[신호\] (?:사용자가 )?(?:룸|다른 대화) ${SENDER}에서 보냈습니다\..*\n\n`);
const UNDELIVERED = /^\[신호 실패\] "(@.*)" 로 보낸 신호가 가지 않았습니다\. ?/;

/**
 * 서버가 다른 대화의 글에 붙인 머리말을 읽는다. 사용자가 직접 쓴 글이면 null.
 * MessageComponent 가 왼쪽 카드로 그릴지, 내보내기가 누구 글로 적을지 정하는 데 쓴다.
 */
export function parseReceivedMessage(content: string): ReceivedMessage | null {
  const reply = REPLY.exec(content);
  if (reply) {
    const [header, title, project, address, state] = reply;
    return {
      kind: 'reply',
      title,
      project,
      address,
      problem: state.includes('중간에 멈췄') ? 'aborted' : state.includes('오류로 끝났') ? 'failed' : undefined,
      body: content.slice(header.length),
    };
  }
  const signal = SIGNAL.exec(content);
  if (signal) {
    const [header, title, project, address] = signal;
    return { kind: 'signal', title, project, address, body: content.slice(header.length) };
  }
  const undelivered = UNDELIVERED.exec(content);
  if (undelivered) {
    return { kind: 'undelivered', title: undelivered[1], body: content.slice(undelivered[0].length) };
  }
  return null;
}
