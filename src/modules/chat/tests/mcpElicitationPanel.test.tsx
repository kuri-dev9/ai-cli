import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import '@/modules/i18n';
import type { PendingPermissionRequest } from '@/shared/types';
import PermissionRequestsBanner from '@/modules/chat/composer/PermissionRequestsBanner';

/**
 * MCP 서버의 입력 요청(elicitation)은 `McpElicitation` 승인 요청으로 온다. 배너는
 * 요청 스키마로 폼을 그려 값과 함께 답하거나, URL 요청이면 링크를 준다.
 * 폼이 스키마에 맞기 전에는 아무것도 보내지 않는다. 기본 언어는 한국어다.
 */

type Decision = { ids: string | string[]; decision: Record<string, unknown> };

// 요소 검사는 불리언으로 비교한다. `assert.equal(element, null)` 이 실패하면
// node:assert 가 jsdom 요소를 통째로 찍다가 메모리를 다 쓴다.
const renderBanner = (request: PendingPermissionRequest) => {
  const decisions: Decision[] = [];
  const view = render(
    <PermissionRequestsBanner
      pendingPermissionRequests={[request]}
      handlePermissionDecision={(ids, decision) => decisions.push({ ids, decision })}
      handleGrantToolPermission={() => ({ success: true })}
    />,
  );
  return { ...view, decisions };
};

const formRequest: PendingPermissionRequest = {
  requestId: 'eli_1',
  toolName: 'McpElicitation',
  input: {
    serverName: 'vault',
    message: 'Which target should this write to?',
    mode: 'form',
    requestedSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', title: 'Target', enum: ['prod', 'dev'], enumNames: ['Production', 'Development'] },
        confirm: { type: 'boolean', title: 'Confirm' },
        count: { type: 'integer', title: 'Count', minimum: 1, maximum: 10 },
        tags: { type: 'array', title: 'Tags', items: { anyOf: [{ const: 'a', title: 'Alpha' }, { const: 'b', title: 'Beta' }] } },
        note: { type: 'string', title: 'Note' },
      },
      required: ['target', 'count'],
    },
  },
};

test('a form request is drawn as a form, not as a tool approval', () => {
  const { getByText, getByLabelText, queryByText } = renderBanner(formRequest);

  assert.ok(getByText('Which target should this write to?'));
  assert.ok(getByText('vault에서 입력을 요청합니다'));
  assert.ok(getByLabelText(/Target/));
  assert.ok(getByLabelText(/Count/));
  assert.equal(queryByText('Permission required') === null, true);
  assert.equal(queryByText('Allow once') === null, true);
});

test('a filled form is accepted with typed content, leaving out empty optional fields', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(formRequest);

  fireEvent.change(getByLabelText(/Target/), { target: { value: '1' } });
  fireEvent.click(getByLabelText(/Confirm/));
  fireEvent.change(getByLabelText(/Count/), { target: { value: '7' } });
  fireEvent.click(getByLabelText('Beta'));
  fireEvent.click(getByLabelText('Alpha'));
  fireEvent.click(getByText('제출'));

  assert.deepEqual(decisions, [{
    ids: 'eli_1',
    // 체크한 순서와 상관없이 서버가 준 순서다.
    decision: { allow: true, updatedInput: { content: { target: 'dev', confirm: true, count: 7, tags: ['a', 'b'] } } },
  }]);
});

test('a form that does not fit its schema is not sent', () => {
  const { getByText, getAllByText, getByLabelText, decisions } = renderBanner(formRequest);

  fireEvent.click(getByText('제출'));
  assert.equal(decisions.length, 0);
  assert.equal(getAllByText('필수 항목입니다').length, 2);

  fireEvent.change(getByLabelText(/Target/), { target: { value: '0' } });
  fireEvent.change(getByLabelText(/Count/), { target: { value: '2.5' } });
  fireEvent.click(getByText('제출'));
  assert.equal(decisions.length, 0);
  assert.ok(getByText('정수를 입력하세요'));

  fireEvent.change(getByLabelText(/Count/), { target: { value: '11' } });
  fireEvent.click(getByText('제출'));
  assert.equal(decisions.length, 0);
  assert.ok(getByText('10 이하여야 합니다'));

  fireEvent.change(getByLabelText(/Count/), { target: { value: '10' } });
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions, [{
    ids: 'eli_1',
    // 체크 안 한 상자도 화면에 보인 "아니요" 라서 false 로 보낸다.
    decision: { allow: true, updatedInput: { content: { target: 'prod', confirm: false, count: 10 } } },
  }]);
});

test('Decline answers with a denial, which the backend turns into decline', () => {
  const { getByText, decisions } = renderBanner(formRequest);

  fireEvent.click(getByText('거절'));
  assert.deepEqual(decisions, [{ ids: 'eli_1', decision: { allow: false } }]);
});

test('a URL request offers its link, and opening it accepts', () => {
  const { getByText, decisions } = renderBanner({
    requestId: 'eli_2',
    toolName: 'McpElicitation',
    input: { serverName: 'auth', message: 'Sign in to continue.', mode: 'url', url: 'https://example.test/login' },
  });

  const link = getByText('링크 열기').closest('a');
  assert.equal(link?.getAttribute('href'), 'https://example.test/login');
  assert.equal(link?.getAttribute('rel'), 'noopener noreferrer');
  fireEvent.click(getByText('링크 열기'));
  assert.deepEqual(decisions, [{ ids: 'eli_2', decision: { allow: true, updatedInput: {} } }]);
});

test('a URL that is not http or https gets no link to open', () => {
  const { getByText, queryByText } = renderBanner({
    requestId: 'eli_3',
    toolName: 'McpElicitation',
    input: { serverName: 'auth', message: 'Open this.', mode: 'url', url: 'javascript:alert(1)' },
  });

  assert.equal(queryByText('링크 열기') === null, true);
  assert.ok(getByText('http와 https 링크만 여기서 열 수 있습니다.'));
  assert.ok(getByText('거절'));
});

const singleField = (requestId: string, property: Record<string, unknown>, required = true): PendingPermissionRequest => ({
  requestId,
  toolName: 'McpElicitation',
  input: {
    serverName: 'vault',
    message: 'One question',
    mode: 'form',
    requestedSchema: { type: 'object', properties: { answer: { title: 'Answer', ...property } }, required: required ? ['answer'] : [] },
  },
});

test('an empty or blank enum value is a real choice, not the placeholder', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(
    singleField('eli_4', { type: 'string', enum: ['', '  ', 'x'], enumNames: ['None', 'Blank', 'X'] }),
  );

  fireEvent.change(getByLabelText(/Answer/), { target: { value: '0' } });
  fireEvent.click(getByText('제출'));
  fireEvent.change(getByLabelText(/Answer/), { target: { value: '1' } });
  fireEvent.click(getByText('제출'));

  assert.deepEqual(decisions.map((entry) => entry.decision), [
    { allow: true, updatedInput: { content: { answer: '' } } },
    { allow: true, updatedInput: { content: { answer: '  ' } } },
  ]);
});

test('length limits count characters, so one emoji fits maxLength 1', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(singleField('eli_5', { type: 'string', maxLength: 1 }));

  fireEvent.change(getByLabelText(/Answer/), { target: { value: '\u{1F44D}' } });
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions, [{ ids: 'eli_5', decision: { allow: true, updatedInput: { content: { answer: '\u{1F44D}' } } } }]);
});

test('an email or uri that the server would reject is not sent', () => {
  const email = renderBanner(singleField('eli_6', { type: 'string', format: 'email' }));
  fireEvent.change(email.getByLabelText(/Answer/), { target: { value: 'not an address' } });
  fireEvent.click(email.getByText('제출'));
  assert.equal(email.decisions.length, 0);
  assert.ok(email.getByText('이메일 주소를 입력하세요'));
  fireEvent.change(email.getByLabelText(/Answer/), { target: { value: 'ada@example.com' } });
  fireEvent.click(email.getByText('제출'));
  assert.deepEqual(email.decisions[0]?.decision, { allow: true, updatedInput: { content: { answer: 'ada@example.com' } } });
  email.unmount();

  const uri = renderBanner(singleField('eli_7', { type: 'string', format: 'uri' }));
  fireEvent.change(uri.getByLabelText(/Answer/), { target: { value: 'example.com/page' } });
  fireEvent.click(uri.getByText('제출'));
  assert.equal(uri.decisions.length, 0);
  assert.ok(uri.getByText('https://example.com 처럼 전체 주소를 입력하세요'));
});

test('a date-time answer is sent as an RFC 3339 instant with an offset', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(singleField('eli_8', { type: 'string', format: 'date-time' }));

  // datetime-local 입력이 주는 값: 지역 시각, 초와 오프셋 없음.
  fireEvent.change(getByLabelText(/Answer/), { target: { value: '2026-11-03T17:05' } });
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions, [{
    ids: 'eli_8',
    decision: { allow: true, updatedInput: { content: { answer: new Date('2026-11-03T17:05').toISOString() } } },
  }]);
});

test('length limits apply to a choice\'s value too', () => {
  const { getByText, getAllByText, getByLabelText, decisions } = renderBanner(
    singleField('eli_9', { type: 'string', enum: ['ab', 'abcdef'], maxLength: 4 }),
  );

  fireEvent.change(getByLabelText(/Answer/), { target: { value: '1' } });
  fireEvent.click(getByText('제출'));
  assert.equal(decisions.length, 0);
  assert.equal(getAllByText('4자 이하로 입력하세요').length, 1);

  fireEvent.change(getByLabelText(/Answer/), { target: { value: '0' } });
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions, [{ ids: 'eli_9', decision: { allow: true, updatedInput: { content: { answer: 'ab' } } } }]);
});

test('a date-time is measured as the UTC instant that is sent, not as typed', () => {
  // '2026-11-03T17:05' 는 16자지만 보내는 순간 값은 24자다.
  const { getByText, getByLabelText, decisions } = renderBanner(
    singleField('eli_10', { type: 'string', format: 'date-time', maxLength: 20 }),
  );

  fireEvent.change(getByLabelText(/Answer/), { target: { value: '2026-11-03T17:05' } });
  fireEvent.click(getByText('제출'));
  assert.equal(decisions.length, 0);
  assert.ok(getByText('20자 이하로 입력하세요'));
});

test('a local time skipped by a DST change is refused, not moved an hour', () => {
  // Node 는 TZ 변경을 바로 반영한다. 이 파일의 worker 는 따로 도는 프로세스다.
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const { getByText, getByLabelText, decisions } = renderBanner(singleField('eli_11', { type: 'string', format: 'date-time' }));

    // 뉴욕은 2026-03-08 02:00 에 03:00 으로 넘어가 02:30 이 없다.
    fireEvent.change(getByLabelText(/Answer/), { target: { value: '2026-03-08T02:30' } });
    fireEvent.click(getByText('제출'));
    assert.equal(decisions.length, 0);
    assert.ok(getByText('날짜와 시간을 입력하세요'));

    // 초와 소수를 붙여도 검사를 빠져나가지 못한다.
    fireEvent.change(getByLabelText(/Answer/), { target: { value: '2026-03-08T02:30:00.001' } });
    fireEvent.click(getByText('제출'));
    assert.equal(decisions.length, 0);

    fireEvent.change(getByLabelText(/Answer/), { target: { value: '2026-03-08T03:30' } });
    fireEvent.click(getByText('제출'));
    assert.deepEqual(decisions, [{
      ids: 'eli_11',
      decision: { allow: true, updatedInput: { content: { answer: '2026-03-08T07:30:00.000Z' } } },
    }]);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

const inputValue = (element: HTMLElement) => (element as HTMLInputElement).value;

test('a date-time default is shown in the picker and sends the same instant', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(
    singleField('eli_12', { type: 'string', format: 'date-time', default: '2026-12-01T10:00:00Z' }),
  );

  // 상태에만 남고 입력칸은 빈 채가 아니라, 화면에 보여야 한다.
  assert.notEqual(inputValue(getByLabelText(/Answer/)), '');
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions, [{
    ids: 'eli_12',
    decision: { allow: true, updatedInput: { content: { answer: '2026-12-01T10:00:00.000Z' } } },
  }]);
});

test('a date-time default keeps its seconds through the picker', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(
    singleField('eli_13', { type: 'string', format: 'date-time', default: '2026-12-01T10:00:30.250+00:00' }),
  );

  assert.notEqual(inputValue(getByLabelText(/Answer/)), '');
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions.map((entry) => entry.decision), [
    { allow: true, updatedInput: { content: { answer: '2026-12-01T10:00:30.250Z' } } },
  ]);
});

test('a default its date input cannot show starts empty and is not sent', () => {
  for (const [requestId, property] of [
    ['eli_14', { type: 'string', format: 'date', default: '2026-12-01T10:00:00Z' }],
    ['eli_15', { type: 'string', format: 'date-time', default: 'next tuesday' }],
    ['eli_16', { type: 'string', format: 'date-time', default: '2026-13-45T10:00:00Z' }],
  ] as const) {
    const required = renderBanner(singleField(requestId, property));
    assert.equal(inputValue(required.getByLabelText(/Answer/)), '');
    fireEvent.click(required.getByText('제출'));
    assert.equal(required.decisions.length, 0);
    assert.ok(required.getByText('필수 항목입니다'));
    required.unmount();

    const optional = renderBanner(singleField(`${requestId}_optional`, property, false));
    fireEvent.click(optional.getByText('제출'));
    assert.deepEqual(optional.decisions.map((entry) => entry.decision), [
      { allow: true, updatedInput: { content: {} } },
    ]);
    optional.unmount();
  }
});

test('a multi-select default that is not among the choices is neither ticked nor sent', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(singleField('eli_17', {
    type: 'array',
    items: { enum: ['a', 'b'] },
    default: ['b', 'gone'],
  }));

  assert.equal((getByLabelText('b') as HTMLInputElement).checked, true);
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions.map((entry) => entry.decision), [
    { allow: true, updatedInput: { content: { answer: ['b'] } } },
  ]);
});

test('a long form scrolls its fields and keeps its buttons outside the scrolling part', () => {
  const { getByText, getByLabelText } = renderBanner(singleField('eli_18', { type: 'string' }));

  // jsdom 에는 레이아웃이 없어 구조만 고정한다.
  const scrollArea = getByLabelText(/Answer/).closest('.overflow-y-auto');
  assert.equal(scrollArea === null, false);
  assert.equal(scrollArea?.contains(getByText('제출')), false);
  assert.equal(scrollArea?.contains(getByText('거절')), false);
  assert.equal(scrollArea?.parentElement?.classList.contains('max-h-[70dvh]'), true);
});

test('있지 않은 날짜는 보내지 않고, 윤년 2월 29일은 보낸다', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(singleField('eli_19', { type: 'string', format: 'date' }));

  // date 입력칸은 있지 않은 날짜를 빈 값으로 바꾸므로, 필수 항목 오류로 막힌다.
  fireEvent.change(getByLabelText(/Answer/), { target: { value: '2026-02-30' } });
  fireEvent.click(getByText('제출'));
  assert.equal(decisions.length, 0);
  assert.ok(getByText('필수 항목입니다'));

  fireEvent.change(getByLabelText(/Answer/), { target: { value: '2028-02-29' } });
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions.map((entry) => entry.decision), [
    { allow: true, updatedInput: { content: { answer: '2028-02-29' } } },
  ]);
});

test('최소 개수보다 적게 고른 여러 개 고르기는 보내지 않는다', () => {
  const { getByText, getByLabelText, decisions } = renderBanner(singleField('eli_20', {
    type: 'array',
    items: { enum: ['a', 'b', 'c'] },
    minItems: 2,
  }));

  fireEvent.click(getByLabelText('a'));
  fireEvent.click(getByText('제출'));
  assert.equal(decisions.length, 0);
  assert.ok(getByText('2개 이상 고르세요'));

  fireEvent.click(getByLabelText('c'));
  fireEvent.click(getByText('제출'));
  assert.deepEqual(decisions.map((entry) => entry.decision), [
    { allow: true, updatedInput: { content: { answer: ['a', 'c'] } } },
  ]);
});
