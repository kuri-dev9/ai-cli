import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { PermissionPanelProps } from '@/shared/types';

/** 폼 필드가 해석된 뒤 가질 수 있는 값. MCP elicitation 이 허용하는 모양 그대로다. */
type FieldValue = string | number | boolean | string[];

type Choice = { value: string; label: string };

/** 요청 스키마의 필드 하나를, 그리고 검사하는 데 필요한 모양으로 읽은 것. */
type ElicitationField = {
  key: string;
  label: string;
  description?: string;
  required: boolean;
  kind: 'text' | 'number' | 'integer' | 'boolean' | 'choice' | 'multi';
  inputType: 'text' | 'email' | 'url' | 'date' | 'datetime-local';
  format?: string;
  choices: Choice[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  initial: string | boolean | string[];
};

/** 서버가 Agent SDK 의 onElicitation 에서 받아 넘겨준 요청. */
type ElicitationInput = {
  serverName?: string;
  displayName?: string;
  title?: string;
  description?: string;
  message?: string;
  mode?: 'form' | 'url';
  url?: string;
  requestedSchema?: { properties?: Record<string, unknown>; required?: unknown };
};

type RawValues = Record<string, string | boolean | string[]>;

const FORMAT_INPUT_TYPES: Record<string, ElicitationField['inputType']> = {
  email: 'email',
  uri: 'url',
  date: 'date',
  'date-time': 'datetime-local',
};

/** 형식별 오류 문구의 i18n 키. 여기 없는 형식은 notTheFormat 을 쓴다. */
const FORMAT_ERROR_KEYS: Record<string, string> = {
  email: 'chat:elicitation.notAnEmail',
  uri: 'chat:elicitation.notAUri',
  date: 'chat:elicitation.notADate',
  'date-time': 'chat:elicitation.notADateTime',
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const asNumber = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/** `enum`(이름은 `enumNames`) 또는 `const`·`title` 로 된 `oneOf`/`anyOf` 에서 선택지를 읽는다. */
const readChoices = (schema: Record<string, unknown>): Choice[] | null => {
  if (Array.isArray(schema.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    return schema.enum.map((value, index) => ({ value: String(value), label: String(names[index] ?? value) }));
  }
  const alternatives = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : null;
  if (alternatives && alternatives.length > 0 && alternatives.every((entry) => 'const' in asRecord(entry))) {
    return alternatives.map((entry) => {
      const record = asRecord(entry);
      return { value: String(record.const), label: String(record.title ?? record.const) };
    });
  }
  return null;
};

// datetime-local 입력이 주는 모양(지역 시각, 초와 소수는 있을 수도 없을 수도)과,
// 같은 모양에 오프셋이 붙은 것. 다른 모양은 짐작하지 않는다.
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const OFFSET_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 순간을 datetime-local 입력이 보여 주는 모양으로 바꾼다. 초는 있을 때만 붙인다. */
const toPickerValue = (instant: Date): string => {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  const minutes = `${pad(instant.getFullYear(), 4)}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}T${pad(instant.getHours())}:${pad(instant.getMinutes())}`;
  const milliseconds = instant.getMilliseconds();
  if (!instant.getSeconds() && !milliseconds) return minutes;
  return `${minutes}:${pad(instant.getSeconds())}${milliseconds ? `.${pad(milliseconds, 3)}` : ''}`;
};

/** 실제로 있는 날짜인지(윤년 포함). */
const isRealDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
};

/**
 * 스키마 기본값을 입력칸이 보여 줄 수 있는 모양으로 바꾼다. 날짜 입력칸은 자기 모양이
 * 아닌 값을 비워서 보여 주는데 상태에는 남아 있어, 아무도 못 본 값이 제출될 수 있다.
 * 그래서 date-time 기본값은 지역 시각으로 바꾸고, 보여 줄 수 없는 기본값은 비운다.
 */
const toInitialText = (format: unknown, fallback: unknown): string => {
  if (fallback === undefined || fallback === null) return '';
  const text = String(fallback);
  if (format === 'date') return DATE_ONLY.test(text) ? text : '';
  if (format !== 'date-time') return text;
  if (!LOCAL_DATE_TIME.test(text) && !OFFSET_DATE_TIME.test(text)) return '';
  const instant = new Date(text);
  return Number.isNaN(instant.getTime()) ? '' : toPickerValue(instant);
};

/** 서버가 정한 순서대로, MCP elicitation 이 허용하는 평평한 객체 스키마를 폼 필드로 읽는다. */
const readFields = (requestedSchema: ElicitationInput['requestedSchema']): ElicitationField[] => {
  const properties = asRecord(requestedSchema?.properties);
  const required = new Set(Array.isArray(requestedSchema?.required) ? requestedSchema.required : []);
  return Object.entries(properties).map(([key, raw]) => {
    const schema = asRecord(raw);
    const itemChoices = schema.type === 'array' ? readChoices(asRecord(schema.items)) : null;
    const choices = itemChoices ?? readChoices(schema);
    let kind: ElicitationField['kind'] = 'text';
    if (itemChoices) kind = 'multi';
    else if (choices) kind = 'choice';
    else if (schema.type === 'boolean') kind = 'boolean';
    else if (schema.type === 'integer') kind = 'integer';
    else if (schema.type === 'number') kind = 'number';

    const fallback = schema.default;
    let initial: ElicitationField['initial'];
    if (kind === 'multi') {
      // 화면에 체크로 보일 수 있는 값만 남긴다. 안 보인 값이 제출되면 안 된다.
      const defaults = Array.isArray(fallback) ? fallback.map(String) : [];
      initial = (choices ?? []).map((choice) => choice.value).filter((value) => defaults.includes(value));
    } else if (kind === 'boolean') {
      initial = fallback === true;
    } else if (kind === 'choice') {
      // 하나 고르기는 선택지의 위치로 들고 있다. 그래야 enum 값이 빈 문자열이어도
      // '' 를 "아직 안 고름" 으로 쓸 수 있다.
      const index = fallback === undefined ? -1 : (choices ?? []).findIndex((choice) => choice.value === String(fallback));
      initial = index >= 0 ? String(index) : '';
    } else {
      initial = toInitialText(schema.format, fallback);
    }

    return {
      key,
      label: typeof schema.title === 'string' && schema.title ? schema.title : key,
      description: typeof schema.description === 'string' ? schema.description : undefined,
      required: required.has(key),
      kind,
      inputType: FORMAT_INPUT_TYPES[String(schema.format)] ?? 'text',
      format: typeof schema.format === 'string' ? schema.format : undefined,
      choices: choices ?? [],
      minLength: asNumber(schema.minLength),
      maxLength: asNumber(schema.maxLength),
      minimum: asNumber(schema.minimum),
      maximum: asNumber(schema.maximum),
      minItems: asNumber(schema.minItems),
      maxItems: asNumber(schema.maxItems),
      initial,
    };
  });
};

/**
 * 필드가 보낼 문자열. datetime-local 입력은 오프셋 없는 지역 시각을 주는데 RFC 3339
 * `date-time` 은 이를 거부하므로, UTC ISO 8601 순간으로 바꿔 보낸다. 날짜가 아니거나
 * 서머타임 전환으로 존재하지 않는 지역 시각이면 null.
 */
const toSubmittedText = (field: ElicitationField, text: string): string | null => {
  if (field.format !== 'date-time') return text;
  const local = LOCAL_DATE_TIME.exec(text);
  if (!local && !OFFSET_DATE_TIME.test(text)) return null;
  const instant = new Date(text);
  if (Number.isNaN(instant.getTime())) return null;
  // 서머타임이 건너뛴 지역 시각(봄의 02:30)은 한 시간 뒤로 해석된다. 아무도 고르지
  // 않은 시각을 보내지 않도록 벽시계 시각이 그대로인지 초 단위까지 확인한다.
  if (local) {
    const [year, month, day, hours, minutes] = local.slice(1, 6).map(Number);
    const seconds = Number(local[6] ?? '0');
    const sameWallTime = instant.getFullYear() === year
      && instant.getMonth() + 1 === month
      && instant.getDate() === day
      && instant.getHours() === hours
      && instant.getMinutes() === minutes
      && instant.getSeconds() === seconds;
    if (!sameWallTime) return null;
  }
  return instant.toISOString();
};

// ajv-formats full 모드의 email 규칙과 같은 식이다. 서버(MCP SDK)가 거부할 값을 미리 막는다.
const EMAIL_PATTERN = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
// 스킴으로 시작하고 공백이 없는 절대 URI. ajv 의 uri 규칙을 단순하게 옮긴 것이다.
const URI_PATTERN = /^[a-z][a-z0-9+.-]*:[^\s"<>\\^`{|}]*$/i;

/**
 * 값이 `format` 에 맞는지. 의존성을 늘리지 않으려고 ajv-formats 대신 손으로 검사한다.
 * 모르는 형식은 검사하지 않는다(서버가 판단한다). date-time 은 toSubmittedText 가
 * 이미 UTC ISO 로 바꿔 두었으므로 여기서는 늘 통과한다.
 */
const matchesFormat = (format: string, value: string): boolean => {
  if (format === 'email') return EMAIL_PATTERN.test(value);
  if (format === 'uri') {
    if (!URI_PATTERN.test(value)) return false;
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  }
  if (format === 'date') {
    const match = DATE_ONLY.exec(value);
    return Boolean(match) && isRealDate(Number(match?.[1]), Number(match?.[2]), Number(match?.[3]));
  }
  return true;
};

/**
 * 하나 고르기나 글 필드가 보낼 문자열. 모든 검사는 입력한 글이 아니라 서버가 검사할
 * 값으로 한다. `answered: false` 는 빈 필드, `text: null` 은 해석되지 않는 date-time.
 */
const toSentString = (
  field: ElicitationField,
  value: RawValues[string] | undefined,
): { answered: false } | { answered: true; text: string | null } => {
  if (field.kind === 'choice') {
    // 위치로 들고 있다. enum 값 자체는 다듬지 않고 보낸다. 빈 값도 진짜 선택이다.
    const choice = typeof value === 'string' && value !== '' ? field.choices[Number(value)] : undefined;
    return choice ? { answered: true, text: choice.value } : { answered: false };
  }
  const typed = typeof value === 'string' ? value.trim() : '';
  return typed ? { answered: true, text: toSubmittedText(field, typed) } : { answered: false };
};

/** http(s) 링크에만 열기 버튼을 준다. 그 밖(특히 `javascript:`)은 글로만 보인다. */
const isOpenableUrl = (url: string | undefined): boolean => {
  if (!url) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
};

const inputClassName = 'w-full rounded-lg border-0 bg-gray-50 px-3 py-1.5 text-[13px] text-gray-900 outline-none ring-1 ring-gray-200 transition-shadow duration-200 placeholder:text-gray-400 focus:ring-2 focus:ring-blue-400 dark:bg-gray-900/60 dark:text-gray-100 dark:ring-gray-700 dark:placeholder:text-gray-600 dark:focus:ring-blue-500';

/**
 * chat 의 PermissionRequestsBanner 가 `McpElicitation` 요청의 패널로 등록해 쓴다.
 * MCP 서버가 도구 실행 중에 사람에게 입력을 묻는 요청이다. 폼 요청은 스키마로 만든
 * 폼으로 그리고 값과 함께 수락하며, URL 요청은 링크를 연다. 제출은
 * `{ allow: true, updatedInput: { content } }`, 거절은 `{ allow: false }` 이고,
 * 답 없이 사라진 요청은 서버가 `cancel` 로 답한다.
 */
export const McpElicitationPanel: React.FC<PermissionPanelProps> = ({ request, onDecision }) => {
  const { t } = useTranslation();
  const input = (request.input ?? {}) as ElicitationInput;
  const isUrlMode = input.mode === 'url';
  const fields = useMemo(() => readFields(input.requestedSchema), [input.requestedSchema]);

  // 입력한 그대로의 값. 숫자를 치다 만 상태가 해석 때문에 사라지지 않도록 원문으로 들고
  // 있다가, 제출할 때 스키마에 맞춰 해석하고 검사한다.
  const [values, setValues] = useState<RawValues>(() =>
    Object.fromEntries(fields.map((field) => [field.key, field.initial])),
  );
  // 제출을 한 번 눌렀는지. 그 전에는 오류를 숨겨 빈 폼이 "필수" 투성이로 열리지 않게 한다.
  const [attempted, setAttempted] = useState(false);

  // 폼에서 스크롤되는 부분. 제출에 실패하면 첫 오류를 보이게 끌어온다.
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  const setValue = useCallback((key: string, value: string | boolean | string[]) => {
    setValues((previous) => ({ ...previous, [key]: value }));
  }, []);

  /** 필드의 오류 문구. 값이 스키마에 맞으면 null. */
  const errorFor = useCallback((field: ElicitationField): string | null => {
    const value = values[field.key];
    if (field.kind === 'boolean') return null;
    if (field.kind === 'multi') {
      const picked = Array.isArray(value) ? value : [];
      if (field.required && picked.length === 0) return t('chat:elicitation.required');
      if (field.minItems !== undefined && picked.length > 0 && picked.length < field.minItems) {
        return t('chat:elicitation.tooFew', { value: field.minItems });
      }
      if (field.maxItems !== undefined && picked.length > field.maxItems) {
        return t('chat:elicitation.tooMany', { value: field.maxItems });
      }
      return null;
    }
    if (field.kind === 'number' || field.kind === 'integer') {
      const text = typeof value === 'string' ? value.trim() : '';
      if (!text) return field.required ? t('chat:elicitation.required') : null;
      const number = Number(text);
      if (!Number.isFinite(number)) return t('chat:elicitation.notANumber');
      if (field.kind === 'integer' && !Number.isInteger(number)) return t('chat:elicitation.notAnInteger');
      if (field.minimum !== undefined && number < field.minimum) return t('chat:elicitation.tooSmall', { value: field.minimum });
      if (field.maximum !== undefined && number > field.maximum) return t('chat:elicitation.tooLarge', { value: field.maximum });
      return null;
    }
    // 하나 고르기와 글 필드: 모든 제한은 보낼 문자열에 건다. date-time 이면 입력칸에
    // 보이는 값이 아니라 UTC 순간이다.
    const sent = toSentString(field, value);
    if (!sent.answered) return field.required ? t('chat:elicitation.required') : null;
    const formatError = () => {
      const key = field.format ? FORMAT_ERROR_KEYS[field.format] : undefined;
      return key ? t(key) : t('chat:elicitation.notTheFormat', { format: field.format });
    };
    if (sent.text === null) return formatError();
    // JSON Schema 는 글자 수를 코드 포인트로 센다. 이모지 하나는 2가 아니라 1이다.
    const length = [...sent.text].length;
    if (field.minLength !== undefined && length < field.minLength) return t('chat:elicitation.tooShort', { value: field.minLength });
    if (field.maxLength !== undefined && length > field.maxLength) return t('chat:elicitation.tooLong', { value: field.maxLength });
    if (field.format && !matchesFormat(field.format, sent.text)) return formatError();
    return null;
  }, [values, t]);

  /** 수락할 때 보낼 값. 비워 둔 선택 필드는 뺀다. */
  const buildContent = useCallback((): Record<string, FieldValue> => {
    const content: Record<string, FieldValue> = {};
    for (const field of fields) {
      const value = values[field.key];
      if (field.kind === 'boolean') {
        // 체크 안 한 상자도 화면에 보인 "아니요" 라서 false 로 보낸다.
        content[field.key] = value === true;
      } else if (field.kind === 'multi') {
        const picked = Array.isArray(value) ? value : [];
        if (picked.length > 0) content[field.key] = picked;
      } else if (field.kind === 'number' || field.kind === 'integer') {
        const text = typeof value === 'string' ? value.trim() : '';
        if (text) content[field.key] = Number(text);
      } else {
        // 위의 검사가 본 것과 같은 문자열이다.
        const sent = toSentString(field, value);
        if (sent.answered && sent.text !== null) content[field.key] = sent.text;
      }
    }
    return content;
  }, [fields, values]);

  const handleSubmit = useCallback((event?: React.FormEvent) => {
    event?.preventDefault();
    setAttempted(true);
    if (fields.some((field) => errorFor(field) !== null)) {
      // 오류를 그린 다음 렌더 뒤에 한다. 버튼은 고정이고 필드만 스크롤되어 오류가 가려 있을 수 있다.
      requestAnimationFrame(() => {
        const alert = scrollAreaRef.current?.querySelector('[role="alert"]');
        alert?.parentElement?.scrollIntoView?.({ block: 'nearest' });
      });
      return;
    }
    onDecision(request.requestId, { allow: true, updatedInput: { content: buildContent() } });
  }, [fields, errorFor, onDecision, request.requestId, buildContent]);

  const handleDecline = useCallback(() => {
    onDecision(request.requestId, { allow: false });
  }, [onDecision, request.requestId]);

  const handleOpenUrl = useCallback(() => {
    onDecision(request.requestId, { allow: true, updatedInput: {} });
  }, [onDecision, request.requestId]);

  const serverLabel = input.displayName || input.serverName || 'MCP';
  const canOpenUrl = isUrlMode && isOpenableUrl(input.url);

  return (
    <div className="w-full" data-testid="mcp-elicitation-panel">
      <div className="relative overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-lg dark:border-gray-700/50 dark:bg-gray-800/90 dark:shadow-2xl">
        <div className="absolute left-0 right-0 top-0 h-[2px] bg-gradient-to-r from-blue-500 via-cyan-400 to-teal-400" />

        <form onSubmit={handleSubmit} noValidate className="flex max-h-[70dvh] flex-col">
          {/* 이 부분만 스크롤한다. 입력창이 숨은 동안 긴 폼이 버튼을 밀어내면 안 된다. */}
          <div ref={scrollAreaRef} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
            <div className="px-4 pb-2 pt-3.5">
              <div className="mb-1.5 flex items-center gap-2">
                <span className="text-[10px] font-medium uppercase tracking-wide text-gray-400 dark:text-gray-500">
                  {t('chat:elicitation.asks', { server: serverLabel })}
                </span>
              </div>
              {input.title && (
                <p className="text-[12px] font-semibold text-gray-700 dark:text-gray-300">{input.title}</p>
              )}
              <p className="whitespace-pre-wrap text-[14px] font-medium leading-snug text-gray-900 dark:text-gray-100">
                {input.message}
              </p>
              {input.description && (
                <p className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">{input.description}</p>
              )}
            </div>

            {isUrlMode ? (
              <div className="px-4 pb-2">
                <code className="block break-all rounded bg-gray-100 px-2 py-1 text-xs text-gray-700 dark:bg-gray-900/60 dark:text-gray-300">{input.url}</code>
                {!canOpenUrl && (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    {t('chat:elicitation.unsafeUrl')}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-3 px-4 pb-3">
                {fields.map((field) => {
                  const id = `${request.requestId}-${field.key}`;
                  const error = attempted ? errorFor(field) : null;
                  const value = values[field.key];
                  // 체크 상자는 늘 답이 있어(안 하면 false) 선택이라고 적지 않는다.
                  const labelText = (
                    <span>
                      {field.label}
                      {!field.required && field.kind !== 'boolean' && (
                        <span className="ml-1 font-normal text-gray-400 dark:text-gray-500">
                          ({t('chat:elicitation.optional')})
                        </span>
                      )}
                    </span>
                  );

                  if (field.kind === 'boolean') {
                    return (
                      <div key={field.key}>
                        <label htmlFor={id} className="flex items-center gap-2 text-[13px] font-medium text-gray-800 dark:text-gray-200">
                          <input
                            id={id}
                            type="checkbox"
                            checked={value === true}
                            onChange={(event) => setValue(field.key, event.target.checked)}
                          />
                          {labelText}
                        </label>
                        {field.description && <p className="ml-6 text-[11px] text-gray-500 dark:text-gray-400">{field.description}</p>}
                      </div>
                    );
                  }

                  if (field.kind === 'multi') {
                    const picked = Array.isArray(value) ? value : [];
                    return (
                      <fieldset key={field.key}>
                        <legend className="text-[13px] font-medium text-gray-800 dark:text-gray-200">{labelText}</legend>
                        {field.description && <p className="text-[11px] text-gray-500 dark:text-gray-400">{field.description}</p>}
                        <div className="mt-1 space-y-1">
                          {field.choices.map((choice) => (
                            <label key={choice.value} className="flex items-center gap-2 text-[13px] text-gray-700 dark:text-gray-300">
                              <input
                                type="checkbox"
                                checked={picked.includes(choice.value)}
                                onChange={(event) => setValue(
                                  field.key,
                                  // 고른 순서가 아니라 서버가 준 순서로 둔다.
                                  event.target.checked
                                    ? field.choices.map((item) => item.value).filter((item) => item === choice.value || picked.includes(item))
                                    : picked.filter((item) => item !== choice.value),
                                )}
                              />
                              {choice.label}
                            </label>
                          ))}
                        </div>
                        {error && <p role="alert" className="mt-0.5 text-[11px] text-red-600 dark:text-red-400">{error}</p>}
                      </fieldset>
                    );
                  }

                  return (
                    <div key={field.key}>
                      <label htmlFor={id} className="block text-[13px] font-medium text-gray-800 dark:text-gray-200">{labelText}</label>
                      {field.description && <p className="text-[11px] text-gray-500 dark:text-gray-400">{field.description}</p>}
                      <div className="mt-1">
                        {field.kind === 'choice' ? (
                          <select
                            id={id}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(event) => setValue(field.key, event.target.value)}
                            className={inputClassName}
                          >
                            <option value="">{t('chat:elicitation.choose')}</option>
                            {field.choices.map((choice, index) => (
                              <option key={index} value={String(index)}>{choice.label}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            id={id}
                            type={field.kind === 'text' ? field.inputType : 'text'}
                            inputMode={field.kind === 'integer' ? 'numeric' : field.kind === 'number' ? 'decimal' : undefined}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(event) => setValue(field.key, event.target.value)}
                            className={inputClassName}
                          />
                        )}
                      </div>
                      {error && <p role="alert" className="mt-0.5 text-[11px] text-red-600 dark:text-red-400">{error}</p>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-gray-100 bg-gray-50/50 px-4 py-2 dark:border-gray-700/50 dark:bg-gray-800/50">
            <button
              type="button"
              onClick={handleDecline}
              className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-gray-600 transition-all duration-150 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700/60"
            >
              {t('chat:elicitation.decline')}
            </button>
            {isUrlMode ? (
              canOpenUrl && (
                <a
                  href={input.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleOpenUrl}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-medium text-white transition-all duration-150 hover:bg-blue-700"
                >
                  {t('chat:elicitation.openLink')}
                </a>
              )
            ) : (
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-medium text-white transition-all duration-150 hover:bg-blue-700"
              >
                {t('chat:elicitation.submit')}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
