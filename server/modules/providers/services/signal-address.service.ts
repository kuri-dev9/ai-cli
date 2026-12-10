import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { appConfigDb, roomsDb, sessionsDb } from '@/modules/database/index.js';
import { buildSelfAddressLine, shortSessionId } from '@/shared/schedule-time.js';
import { getModuleDirectory } from '@/shared/utils.js';

/**
 * AI 에게 알려 줄 "자기 주소" 줄.
 *
 * 다른 대화에 일을 맡기고 답을 받으려면 AI 가 자기 주소를 알아야 한다. 룸 참가자의
 * 세션은 신호를 받지 않으므로, 룸 참가자에게는 룸(방장 세션)의 주소를 알려 준다 —
 * 그쪽으로 온 신호는 룸 메시지로 올라간다.
 */
export function buildSelfAddressLineForSession(sessionId: string | null | undefined): string | null {
  if (!sessionId) {
    return null;
  }
  const participant = roomsDb.getParticipantBySession(sessionId);
  const room = participant ? roomsDb.getRoom(participant.room_id) : roomsDb.getRoomByHostSession(sessionId);
  if (room) {
    return buildSelfAddressLine(shortSessionId(room.host_session_id), true);
  }
  return buildSelfAddressLine(shortSessionId(sessionId));
}

/*
 * 신호 도구(MCP) 설정과 그 토큰.
 *
 * 실행마다 도구를 붙이므로 실행 쪽(여기)에 둔다. 신호 API(scheduled-messages)는
 * 토큰을 확인할 때만 여기를 부른다 — 반대로 실행 쪽이 신호 모듈을 가져오면 룸을
 * 거쳐 다시 실행 쪽으로 돌아오는 순환이 생겨 서버가 뜨다 멈춘다.
 */

const SECRET_KEY = 'agent_signal_secret';
export const AGENT_SIGNAL_MCP_NAME = 'ai_cli_signal';
/** 신호 도구 이름. Claude 허용 목록이 쓴다. */
export const AGENT_SIGNAL_TOOL_NAMES = ['signal_whoami', 'signal_targets', 'signal_send', 'signal_inbox'] as const;

function readSecret(): string {
  const existing = appConfigDb.get(SECRET_KEY);
  if (existing) {
    return existing;
  }
  const secret = randomBytes(32).toString('hex');
  appConfigDb.set(SECRET_KEY, secret);
  return secret;
}

function sign(sessionId: string): string {
  return createHmac('sha256', readSecret()).update(sessionId).digest('hex');
}

/** 이 대화의 실행에 넘겨줄 토큰. 대화 id 를 서버 비밀값으로 서명한 것이다. */
export function issueAgentSignalToken(sessionId: string): string {
  return `${sessionId}.${sign(sessionId)}`;
}

/** 토큰이 맞으면 그 대화 id, 아니면 null. */
export function verifyAgentSignalToken(token: string): string | null {
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const sessionId = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'utf8');
  const expected = Buffer.from(sign(sessionId), 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  return sessionsDb.getSessionById(sessionId) ? sessionId : null;
}

const moduleDirectory = getModuleDirectory(import.meta.url);

/**
 * 실행에 붙일 신호 도구 설정. 빌드된 도구 스크립트가 없으면(개발 중 tsx 로만 돌 때)
 * 붙이지 않는다 — 답의 `[신호 …]` 줄은 그대로 쓸 수 있다.
 */
export function buildAgentSignalMcpServer(sessionId: string | null | undefined): {
  command: string;
  args: string[];
  env: Record<string, string>;
} | null {
  if (!sessionId || !sessionsDb.getSessionById(sessionId)) {
    return null;
  }
  const scriptPath = path.join(moduleDirectory, '..', '..', 'scheduled-messages', 'agent-signal-mcp.js');
  if (!fs.existsSync(scriptPath)) {
    return null;
  }
  const port = process.env.SERVER_PORT || process.env.PORT || '3001';
  return {
    command: process.execPath,
    args: [scriptPath],
    env: {
      AI_CLI_SIGNAL_URL: `http://127.0.0.1:${port}/api/agent-signals`,
      AI_CLI_SIGNAL_TOKEN: issueAgentSignalToken(sessionId),
    },
  };
}
