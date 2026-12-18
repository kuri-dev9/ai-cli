/**
 * Claude SDK Integration
 *
 * This module provides SDK-based integration with Claude using the @anthropic-ai/claude-agent-sdk.
 * It mirrors the interface of claude-cli.js but uses the SDK internally for better performance
 * and maintainability.
 *
 * Key features:
 * - Direct SDK integration without child processes
 * - Session management with abort capability
 * - Options mapping between CLI and SDK formats
 * - WebSocket message streaming
 */

import crypto from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';

import { query } from '@anthropic-ai/claude-agent-sdk';

import {
  appendFilesInputTag,
  buildClaudeUserContent,
  normalizeImageDescriptors
} from '@/shared/image-attachments.js';
import {
  CLAUDE_PREDEFINED_MODELS,
  CLAUDE_ULTRACODE_EFFORT
} from '@/modules/providers/list/claude/claude-models.provider.js';
import { createClaudeTurnTracker } from '@/modules/providers/list/claude/claude-turn-tracker.js';
import { claudeAccountService } from '@/modules/providers/services/claude-account.service.js';
import { readClaudeLocalModel } from '@/modules/providers/services/claude-local-endpoint.service.js';
import { AGENT_SIGNAL_MCP_NAME, AGENT_SIGNAL_TOOL_NAMES, buildAgentSignalMcpServer, buildSelfAddressLineForSession } from '@/modules/providers/services/signal-address.service.js';
import { APP_SIGNAL_PROMPT } from '@/shared/schedule-time.js';
import { readChartPrompt } from '@/modules/providers/services/chart-settings.service.js';
import { readDisabledSkills } from '@/modules/providers/services/disabled-skills.service.js';
import { localModelInstructionsService } from '@/modules/providers/services/local-model-instructions.service.js';
import { claudeRateLimitService } from '@/modules/providers/services/claude-rate-limit.service.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import {
  createNotificationEvent,
  notifyBackgroundWorkCompleted,
  notifyRunFailed,
  notifyRunStopped,
  notifyUserIfEnabled
} from '@/modules/notifications/index.js';
import { createCompleteMessage, createNormalizedMessage, getClaudeConfigFilePath } from '@/shared/utils.js';

/** 앱이 대신 맡는 내장 도구. 예약은 앱의 예약 저장소로 건다. */
const APP_REPLACED_TOOLS = ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'];

const activeSessions = new Map();
const pendingToolApprovals = new Map();
// Sessions cancelled via abort-session. The abort handler already sent the
// terminal `complete` (aborted: true) to the client, so the run loop must not
// emit a second one when its generator winds down.
const abortedSessionIds = new Set();
// Query instances interrupted because a newer run took over their session id
// (see addSession). Their run loops must stay silent on wind-down: the map
// entry, the abort flag, and all client-facing events belong to the new run.
const supersededInstances = new WeakSet();

// 질문과 승인 요청이 답을 기다리는 시간. 지나면 요청을 닫고 모델에게 턴을 끝내라고 한다.
// 끝없이 기다리면 화면에서 요청을 놓쳤을 때 대화가 "작업중"인 채로 영영 멈춘다.
const TOOL_APPROVAL_TIMEOUT_MS = parseInt(process.env.CLAUDE_TOOL_APPROVAL_TIMEOUT_MS, 10) || 10 * 60 * 1000;

const APPROVAL_TIMED_OUT_MESSAGE = [
  `The user did not respond within ${Math.round(TOOL_APPROVAL_TIMEOUT_MS / 60000)} minutes, so this request was closed automatically.`,
  'They have not refused; they were most likely away.',
  'Do not guess the answer, and do not ask again with a tool.',
  'End your turn now with a short message that says what you need from the user, including the choices if there were any, so they can reply when they are back.',
].join(' ');

// How long background work is allowed to keep running after a turn ends. This drives
// two halves of the same behaviour:
//
//  1. Passed to the spawned CLI as CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, which is how
//     long it waits for still-running background *agents* before killing them.
//  2. A backstop on how long we hold the SDK's stdin open after a turn's `result`.
//     The SDK closes stdin as soon as a turn ends, and the CLI reads that EOF as
//     "print wind-down" — killing background *shells* after a short grace period,
//     which the ceiling above does not cover. Holding stdin open also lets the CLI
//     push follow-up turns (background-task completions, Monitor notifications,
//     scheduled wake-ups).
//
// The hold normally ends long before this: a turn with nothing outstanding closes
// stdin immediately, background work releases it as soon as it reports back, and a
// new turn supersedes the previous hold. This ceiling only catches background work
// that never reports at all, so an abandoned session cannot leak a CLI process
// forever. The timer resets on every message, so it measures silence, not total time.
const BG_WAIT_CEILING_MS = 30 * 60 * 1000;

// 끼워 넣은 글을 읽지 않은 채 턴이 끝났을 때, CLI 가 그 글로 잇는 다음 턴을 기다리는 시간.
// 보통은 `result` 뒤 곧바로 시작한다. 글을 버린 CLI 때문에 실행이 "작업중"으로 남지 않게만 막는다.
// 테스트가 짧게 줄일 수 있게 실행마다 환경 변수를 읽는다.
const readSteerFollowUpGraceMs = () => parseInt(process.env.CLAUDE_STEER_FOLLOW_UP_GRACE_MS, 10) || 30 * 1000;

// 앱 예약 쓰는 법. 실행이 끝나면 앱(scheduled-messages)이 답에서 이 줄을 읽어
// 이 대화 앞으로 예약을 건다. 시각이 되면 할 일이 이 대화의 다음 메시지로 온다.
//
// 뒤쪽은 오래 걸리는 백그라운드 작업에 대한 힌트다.
// 백그라운드 셸은 턴이 끝난 뒤 보고가 오기 전에 새 턴(사용자 메시지)에 밀리거나
// 출력 없이 BG_WAIT_CEILING_MS 가 지나면 정리된다. 그러면 결과를 영영 받지 못해
// 대화가 중간에 끊긴 것처럼 보인다. 무조건 자동 예약을 거는 대신, 모델이 스스로
// 확인 예약을 남기고 작업은 세션 밖에서 살아남게 띄우도록 안내한다.
const APP_SCHEDULE_PROMPT = [
  '# Scheduling (this app)',
  'To do something later (at a time, or after a delay), do not use sleep/polling loops or cron tools.',
  'Instead put a line in your reply: "[예약 14:50] <what to do>". The app sends <what to do> back to this conversation at that time.',
  'Time forms: "14:50", "2026-11-03 14:50", "+10분", "+2시간" (server local time). To cancel one, write "[예약취소 #<id>]" with the id shown in the app\'s schedule list.',
  'Only write the line when you mean to schedule; say in plain words what you scheduled.',
  '',
  '## Long-running background work',
  `In this app a background task's completion report is not guaranteed. Background shells and agents tied to this session are stopped when the user sends a new message before they report, or after about ${Math.round(BG_WAIT_CEILING_MS / 60000)} minutes without output.`,
  'So when you end a turn while work you started will run longer than a few minutes, and you mean to continue once it is done:',
  '- Also leave a check-back line, timed to when the work should be finished: "[예약 +25분] Check whether <job> finished (<where to look>) and continue with <next step>".',
  '- Prefer starting such work so it outlives this session: the project\'s own job queue or service if it has one, or a detached process that writes its progress and result to a file. Name that file or status command in the check-back line.',
  '- When the check fires and the work is not done yet, report briefly and schedule the next check. If it failed, say so and decide what to do.',
  'Skip the check-back for work that will finish within a few minutes, and do not add a second one while one for the same job is still pending.',
  '',
  APP_SIGNAL_PROMPT,
].join('\n');

const TOOLS_REQUIRING_INTERACTION = new Set(['AskUserQuestion', 'ExitPlanMode']);

// Ultracode is a session-scoped setting rather than an SDK effort level: it pairs xhigh
// effort with standing dynamic-workflow orchestration, and the CLI only honours it when
// Workflows are enabled. The catalog offers it as an effort choice for the picker, so the
// selection is translated back into the two options the SDK actually understands here.
const ULTRACODE_SDK_EFFORT = 'xhigh';

function resolveClaudeEffort(model, effort, modelsDefinition = CLAUDE_PREDEFINED_MODELS) {
  const selectedModel = modelsDefinition?.OPTIONS?.find((option) => option.value === model) || null;
  const allowedEfforts = selectedModel?.effort?.values
    ?.map((value) => value.value) || [];
  return typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort
    : undefined;
}

/**
 * Writes the resolved effort choice onto the SDK options, expanding `ultracode` into the
 * xhigh effort level plus the session-scoped settings it requires.
 * @param {Object} sdkOptions - SDK options being built
 * @param {string|undefined} resolvedEffort - Catalog-validated effort selection
 */
function applyClaudeEffort(sdkOptions, resolvedEffort) {
  if (!resolvedEffort) {
    return;
  }

  if (resolvedEffort !== CLAUDE_ULTRACODE_EFFORT) {
    sdkOptions.effort = resolvedEffort;
    return;
  }

  sdkOptions.effort = ULTRACODE_SDK_EFFORT;
  sdkOptions.settings = {
    ...(sdkOptions.settings || {}),
    ultracode: true,
    enableWorkflows: true
  };
}

function createRequestId() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

function waitForToolApproval(requestId, options = {}) {
  const { timeoutMs = TOOL_APPROVAL_TIMEOUT_MS, signal, onCancel, metadata } = options;

  return new Promise(resolve => {
    let settled = false;

    const finalize = (decision) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(decision);
    };

    let timeout;

    const cleanup = () => {
      pendingToolApprovals.delete(requestId);
      if (timeout) clearTimeout(timeout);
      if (signal && abortHandler) {
        signal.removeEventListener('abort', abortHandler);
      }
    };

    if (timeoutMs > 0) {
      timeout = setTimeout(() => {
        onCancel?.('timeout');
        finalize(null);
      }, timeoutMs);
    }

    const abortHandler = () => {
      onCancel?.('cancelled');
      finalize({ cancelled: true });
    };

    if (signal) {
      if (signal.aborted) {
        onCancel?.('cancelled');
        finalize({ cancelled: true });
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    const resolver = (decision) => {
      finalize(decision);
    };
    // Attach metadata for getPendingApprovalsForSession lookup
    if (metadata) {
      Object.assign(resolver, metadata);
    }
    pendingToolApprovals.set(requestId, resolver);
  });
}

function resolveToolApproval(requestId, decision) {
  const resolver = pendingToolApprovals.get(requestId);
  if (resolver) {
    resolver(decision);
  }
}

// MCP 서버가 사람에게 입력을 묻는 요청(elicitation)을 화면에 보낼 때 쓰는 이름.
// 모델이 부르는 도구가 아니다. 이 이름으로 화면의 McpElicitation 패널이 뜨고,
// 대기 중 승인 목록에도 실려 새로 고침 뒤에도 다시 보인다.
// 화면 쪽 src/shared/constants.ts 의 MCP_ELICITATION_TOOL_NAME 과 같아야 한다.
const MCP_ELICITATION_TOOL_NAME = 'McpElicitation';

/**
 * 화면의 답을 MCP elicitation 결과로 바꾼다. queryClaudeSDK 의 onElicitation 과 테스트가 쓴다.
 * - 답이 없음(10분 만료, 중단, 실행 종료) → `cancel`. 절대 null 을 돌려주지 않는다.
 *   SDK 에서 null 은 "다른 곳에서 답했다"는 뜻이라 서버가 답을 못 받는다.
 * - 거절(allow:false) → `decline`
 * - URL 모드 수락 → 내용 없는 `accept` (페이지를 여는 데 동의한 것뿐이다)
 * - 폼 수락 → `accept` + 내용. 값은 원시값과 문자열 배열만 남긴다.
 * @param {{ allow?: boolean, cancelled?: boolean, updatedInput?: unknown } | null | undefined} decision
 * @param {'form' | 'url' | undefined} mode
 * @returns {{ action: 'accept' | 'decline' | 'cancel', content?: Record<string, string | number | boolean | string[]> }}
 */
export function toElicitationResult(decision, mode) {
  if (!decision || decision.cancelled) {
    return { action: 'cancel' };
  }
  if (!decision.allow) {
    return { action: 'decline' };
  }
  if (mode === 'url') {
    return { action: 'accept' };
  }
  const updatedInput = decision.updatedInput;
  const content = updatedInput && typeof updatedInput === 'object' ? updatedInput.content : undefined;
  const fields = {};
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    for (const [key, value] of Object.entries(content)) {
      // 폼 필드는 평평한 원시값이거나, 여러 개 고르기의 문자열 목록이다.
      const isPrimitive = typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean';
      const isStringList = Array.isArray(value) && value.every((item) => typeof item === 'string');
      if (isPrimitive || isStringList) {
        fields[key] = value;
      }
    }
  }
  return { action: 'accept', content: fields };
}

/**
 * SDK `onElicitation` 콜백을 만든다. queryClaudeSDK 와 테스트가 쓴다.
 * 요청은 다른 승인과 같은 `permission_request` 로 보내므로 열린 모든 탭에 뜨고,
 * 새로 고침 뒤에도 다시 보이며, 사이드바 표시와 알림도 그대로 따라온다.
 * 다른 승인처럼 10분이 지나면 닫고 `cancel` 로 답한다.
 * @param {{
 *   ws: { send: (message: unknown) => void },
 *   emitNotification: (event: unknown) => void,
 *   getSessionIds: () => { appSessionId: string | null, streamSessionId: string | null },
 *   sessionSummary?: string,
 *   timeoutMs?: number,
 * }} params
 */
export function createElicitationHandler({ ws, emitNotification, getSessionIds, sessionSummary, timeoutMs = TOOL_APPROVAL_TIMEOUT_MS }) {
  return async (request, elicitationOptions) => {
    const requestId = createRequestId();
    const mode = request?.mode === 'url' ? 'url' : 'form';
    const input = {
      serverName: request?.serverName,
      message: request?.message,
      mode,
      requestedSchema: request?.requestedSchema,
      url: request?.url,
      elicitationId: request?.elicitationId,
      title: request?.title,
      displayName: request?.displayName,
      description: request?.description,
    };
    const { appSessionId, streamSessionId } = getSessionIds();
    const expiresAt = timeoutMs > 0 ? new Date(Date.now() + timeoutMs).toISOString() : undefined;
    const serverLabel = request?.displayName || request?.serverName || 'MCP';

    ws.send(createNormalizedMessage({ kind: 'permission_request', requestId, toolName: MCP_ELICITATION_TOOL_NAME, input, expiresAt, sessionId: streamSessionId, provider: 'claude' }));
    emitNotification(createNotificationEvent({
      provider: 'claude',
      sessionId: appSessionId,
      kind: 'action_required',
      code: 'agent.notification',
      meta: { message: `${serverLabel}: ${request?.message ?? ''}`, sessionName: sessionSummary },
      severity: 'warning',
      requiresUserAction: true,
      dedupeKey: `claude:elicitation:${appSessionId || 'none'}:${requestId}`
    }));

    const decision = await waitForToolApproval(requestId, {
      timeoutMs,
      signal: elicitationOptions?.signal,
      metadata: {
        _sessionId: appSessionId,
        _toolName: MCP_ELICITATION_TOOL_NAME,
        _input: input,
        _receivedAt: new Date(),
        _expiresAt: expiresAt,
      },
      onCancel: (reason) => {
        ws.send(createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason, sessionId: streamSessionId, provider: 'claude' }));
      }
    });
    if (decision && !decision.cancelled) {
      // canUseTool 과 같다. 답한 요청을 다른 탭과 재생 버퍼에서 거둔다.
      ws.send(createNormalizedMessage({ kind: 'permission_resolved', requestId, sessionId: streamSessionId, provider: 'claude' }));
    }
    return toElicitationResult(decision, mode);
  };
}

// Match stored permission entries against a tool + input combo.
// This only supports exact tool names, the Bash(command:*) shorthand used by
// the UI, and MCP server-wide rules (`mcp__server` / `mcp__server__*`, the same
// meaning Claude Code gives them); it intentionally does not implement full
// glob semantics, introduced to stay consistent with the UI's "Allow rule" format.
function matchesToolPermission(entry, toolName, input) {
  if (!entry || !toolName) {
    return false;
  }

  if (entry === toolName) {
    return true;
  }

  // 서버 단위 규칙. 끝에 `__` 까지 붙여 비교해 `mcp__a` 가 `mcp__ab__x` 를 열지 않게 한다.
  const mcpServerMatch = entry.match(/^(mcp__[^_]+(?:_[^_]+)*)(?:__\*)?$/);
  if (mcpServerMatch && toolName.startsWith(`${mcpServerMatch[1]}__`)) {
    return true;
  }

  const bashMatch = entry.match(/^Bash\((.+):\*\)$/);
  if (toolName === 'Bash' && bashMatch) {
    const allowedPrefix = bashMatch[1];
    let command = '';

    if (typeof input === 'string') {
      command = input.trim();
    } else if (input && typeof input === 'object' && typeof input.command === 'string') {
      command = input.command.trim();
    }

    if (!command) {
      return false;
    }

    return command.startsWith(allowedPrefix);
  }

  return false;
}

function mapCliOptionsToSDK(options = {}) {
  const {
    providerSessionId, cwd, toolsSettings, permissionMode, effort, resumeAnchorId, resumeFromScratch,
    claudeAccountId,
  } = options;

  const sdkOptions = {};

  // Forward all host env vars (e.g. ANTHROPIC_BASE_URL) to the subprocess.
  // Since SDK 0.2.113, options.env replaces process.env instead of overlaying it.
  sdkOptions.env = { ...process.env, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(BG_WAIT_CEILING_MS) };

  // The session picked a registered Claude account (not this process's own
  // `CLAUDE_CONFIG_DIR`) — point only this call's env at that account's
  // config dir, instead of touching `process.env` and racing concurrent
  // calls for other sessions/accounts. An unknown or removed account id
  // falls back to the process default (`resolveAccount` returns undefined).
  const account = claudeAccountService.resolveAccount(claudeAccountId);
  if (account) {
    if (account.configDir) {
      sdkOptions.env.CLAUDE_CONFIG_DIR = account.configDir;
    } else {
      delete sdkOptions.env.CLAUDE_CONFIG_DIR;
    }
  }

  // Runs use the Claude Code binary the SDK ships unless CLAUDE_CLI_PATH names
  // another one. The SDK and its bundled CLI are released as a pair; handing it
  // whatever `claude` is on PATH broke runs whenever the SDK was updated past
  // that install (e.g. SDK 0.3.337 needs CLI >= 2.1.326 to read MCP servers
  // over stdin, and ends the session otherwise).
  // An explicit path is still resolved eagerly on Windows because the SDK uses
  // raw child_process.spawn, which does not follow npm's shell wrappers.
  const configuredCliPath = process.env.CLAUDE_CLI_PATH?.trim();
  const claudeExecutablePath = configuredCliPath
    ? resolveClaudeCodeExecutablePath(configuredCliPath)
    : undefined;
  if (claudeExecutablePath) {
    sdkOptions.pathToClaudeCodeExecutable = claudeExecutablePath;
  }

  if (cwd) {
    sdkOptions.cwd = cwd;
  }

  if (permissionMode && permissionMode !== 'default') {
    sdkOptions.permissionMode = permissionMode;
  }

  const settings = toolsSettings || {
    allowedTools: [],
    disallowedTools: [],
    skipPermissions: false
  };

  if (settings.skipPermissions && permissionMode !== 'plan') {
    sdkOptions.permissionMode = 'bypassPermissions';
  }

  let allowedTools = [...(settings.allowedTools || [])];

  if (permissionMode === 'plan') {
    const planModeTools = ['Read', 'Task', 'exit_plan_mode', 'TodoRead', 'TodoWrite', 'WebFetch', 'WebSearch'];
    for (const tool of planModeTools) {
      if (!allowedTools.includes(tool)) {
        allowedTools.push(tool);
      }
    }
  }

  sdkOptions.allowedTools = allowedTools;

  // Use the tools preset to make all default built-in tools available (including AskUserQuestion).
  // This was introduced in SDK 0.1.57. Omitting this preserves existing behavior (all tools available),
  // but being explicit ensures forward compatibility and clarity.
  sdkOptions.tools = { type: 'preset', preset: 'claude_code' };

  // 내장 예약 도구는 그 CLI 프로세스 안에만 예약을 두어 앱이 모르고, 프로세스가
  // 끝나면 사라진다. 앱의 예약(아래 시스템 프롬프트의 `[예약 …]` 줄)을 쓰게 막는다.
  sdkOptions.disallowedTools = [
    ...(settings.disallowedTools || []),
    ...APP_REPLACED_TOOLS.filter((tool) => !(settings.disallowedTools || []).includes(tool)),
  ];

  // 로컬 서버는 자기 모델만 안다. `fable` 같은 이름이 실려 와도 연결한 모델로 돌린다.
  sdkOptions.model = readClaudeLocalModel(account?.configDir)?.model
    || options.model || CLAUDE_PREDEFINED_MODELS.DEFAULT;

  applyClaudeEffort(sdkOptions, resolveClaudeEffort(
    sdkOptions.model,
    effort,
    options.effortModels || CLAUDE_PREDEFINED_MODELS,
  ));

  // 자기 주소를 함께 알려 준다. 다른 대화에 일을 맡기고 답을 받으려면 필요하다.
  const selfAddressLine = buildSelfAddressLineForSession(options.sessionId);
  const localInstructions = localModelInstructionsService.buildPrompt(account?.configDir);
  sdkOptions.systemPrompt = {
    type: 'preset',
    preset: 'claude_code',
    append: [APP_SCHEDULE_PROMPT, selfAddressLine, options.chartPrompt && `\n${options.chartPrompt}`, localInstructions && `\n${localInstructions}`].filter(Boolean).join('\n'),
  };

  // Without this the SDK only yields whole `assistant` messages, so a reply
  // lands in one lump after it is fully generated. Turning it on adds
  // `stream_event` wrappers carrying the raw Anthropic token deltas, which
  // the normalizer turns into `stream_delta` for the live preview bubble.
  sdkOptions.includePartialMessages = true;

  sdkOptions.settingSources = ['project', 'user', 'local'];

  // The SDK resumes with the provider-native session id, never the app id.
  // `resumeFromScratch` is set when the very first prompt of a conversation was
  // edited: there is nothing before it to resume through, so the turn has to
  // start the conversation over instead.
  if (providerSessionId && !resumeFromScratch) {
    sdkOptions.resume = providerSessionId;

    // Editing an already-sent message re-runs the conversation truncated just
    // before it. `resumeSessionAt` is inclusive of the uuid it names, so the
    // caller resolves the last row to KEEP and passes that — never the edited
    // turn itself, which would leave the original prompt in context.
    if (resumeAnchorId) {
      sdkOptions.resumeSessionAt = resumeAnchorId;
    }
  }

  return sdkOptions;
}

/**
 * True when the error only says the Claude Code child process is gone
 * (e.g. "Claude Code process exited with code 143"). Tearing a run down —
 * closing its stdin, or the server shutting down — makes the SDK send the CLI
 * SIGTERM, so an interrupt() that races it rejects with this even though the
 * run did stop. Exit 143 = 128 + SIGTERM.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isClaudeProcessExitError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /Claude Code process (exited with code \d+|terminated by signal)/i.test(message);
}

const SUPERSEDED_INTERRUPT_TIMEOUT_MS = 5000;

/**
 * 새 실행에 자리를 내준 실행을 끝낸다.
 *
 * 먼저 `interrupt()` 로 하던 턴을 멈추게 하고(기록에 중단이 남는다), 그다음 입력을 닫고
 * `close()` 로 프로세스를 끝낸다. 예전에는 입력을 먼저 닫아 `interrupt()` 가 "Query closed
 * before response received" 로 실패했고, 실패해도 기록만 남겨 앞 실행이 백그라운드 작업
 * 알림을 받으며 15분 넘게 같은 대화를 함께 이어 썼다 — 기록이 두 갈래로 갈라졌다.
 * 자리를 내준 실행의 이벤트는 어차피 버리므로 끝까지 살려 둘 까닭이 없다.
 *
 * @param {{ interrupt: () => Promise<unknown>, close?: () => void }} instance
 * @param {(() => void) | null | undefined} releaseInput
 * @param {{ sessionId?: string, timeoutMs?: number }} [options]
 * @returns {Promise<'closed' | 'exited'>}
 */
export async function stopSupersededQuery(instance, releaseInput, { sessionId, timeoutMs = SUPERSEDED_INTERRUPT_TIMEOUT_MS } = {}) {
  let timer = null;
  try {
    await Promise.race([
      Promise.resolve().then(() => instance.interrupt()),
      new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
  } catch (error) {
    // 이미 끝난 프로세스 — 바라던 대로다.
    if (isClaudeProcessExitError(error)) {
      releaseInput?.();
      return 'exited';
    }
    console.warn(`Interrupting superseded run for session ${sessionId} failed, closing it: ${error?.message || error}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
  releaseInput?.();
  try {
    instance.close?.();
  } catch (error) {
    console.warn(`Closing superseded run for session ${sessionId} failed: ${error?.message || error}`);
  }
  return 'closed';
}

/**
 * Adds a session to the active sessions map
 * @param {string} sessionId - Session identifier
 * @param {Object} queryInstance - SDK query instance
 * @param {Object} writer - WebSocket writer for reconnect support
 * @param {Function} releaseInput - Closes the held stdin stream so the CLI can exit
 * @param {Function} steerInput - 실행 중인 턴에 사용자 글을 끼워 넣는다(steerClaudeSDKSession)
 */
function addSession(sessionId, queryInstance, writer = null, releaseInput = null, steerInput = null) {
  const existing = activeSessions.get(sessionId);
  // A different live instance under the same key means an earlier run was
  // superseded without being stopped (e.g. an abort that raced run setup and
  // found nothing to interrupt). Overwriting it here would strand its
  // generator forever — this map entry is the only handle for interrupting
  // it. Stop it directly rather than via abortClaudeSDKSession, whose
  // session-keyed abortedSessionIds flag would be consumed by the new run
  // and suppress its terminal `complete`.
  const superseding = Boolean(
    existing && existing.status === 'active' && existing.instance && existing.instance !== queryInstance
  );
  if (superseding) {
    supersededInstances.add(existing.instance);
    void stopSupersededQuery(existing.instance, existing.releaseInput, { sessionId });
  }
  const carried = superseding ? null : existing;
  activeSessions.set(sessionId, {
    instance: queryInstance,
    startTime: carried?.startTime || Date.now(),
    status: 'active',
    writer,
    // Re-registered mid-run once the provider session id lands; keep the closer.
    releaseInput: releaseInput || carried?.releaseInput || null,
    // 닫는 함수처럼 끼워 넣는 입구도 다시 등록할 때 이어 받는다.
    steerInput: steerInput || carried?.steerInput || null
  });
}

/**
 * Removes a session from the active sessions map
 * @param {string} sessionId - Session identifier
 */
function removeSession(sessionId) {
  activeSessions.delete(sessionId);
}

/**
 * Gets a session from the active sessions map
 * @param {string} sessionId - Session identifier
 * @returns {Object|undefined} Session data or undefined
 */
function getSession(sessionId) {
  return activeSessions.get(sessionId);
}

/**
 * Gets all active session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getAllSessions() {
  return Array.from(activeSessions.keys());
}

/**
 * Transforms SDK messages to WebSocket format expected by frontend
 * @param {Object} sdkMessage - SDK message object
 * @returns {Object} Transformed message ready for WebSocket
 */
function transformMessage(sdkMessage) {
  // Extract parent_tool_use_id for subagent tool grouping
  if (sdkMessage.parent_tool_use_id) {
    return {
      ...sdkMessage,
      parentToolUseId: sdkMessage.parent_tool_use_id
    };
  }
  return sdkMessage;
}

/**
 * True for the user bubble the SDK echoes for a subagent's own prompt.
 *
 * Subagent traffic carries `parent_tool_use_id`, so this echo lands in the main
 * thread and stacks a second copy of the prompt right below the Agent tool card
 * that already displays it. It also disappears on reload, because the transcript
 * keeps that turn in the subagent's sidechain rather than the session file.
 * @param {Object} message - Normalized message about to be sent to the client
 * @returns {boolean}
 */
export function isSubagentPromptEcho(message) {
  return Boolean(message?.parentToolUseId) && message.role === 'user' && message.kind === 'text';
}

function readNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * @typedef {Object} TokenBudget
 * @property {number} used
 * @property {number} total
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} [cacheReadTokens]
 * @property {number} [cacheCreationTokens]
 * @property {number} [cacheTokens]
 * @property {{ input: number, output: number }} breakdown
 */

/**
 * Builds a context-window budget from an Anthropic-shaped usage payload.
 *
 * `input_tokens + cache_read + cache_creation` is one request's whole prompt,
 * which is exactly what the context window holds at that moment.
 * @param {Object} messageUsage - Anthropic usage payload
 * @returns {TokenBudget} Token budget object
 */
function buildTokenBudget(messageUsage) {
  const directInputTokens = readNumber(messageUsage.input_tokens ?? messageUsage.inputTokens);
  const cacheCreationTokens = readNumber(messageUsage.cache_creation_input_tokens ?? messageUsage.cacheCreationInputTokens ?? messageUsage.cacheCreationTokens);
  const cacheReadTokens = readNumber(messageUsage.cache_read_input_tokens ?? messageUsage.cacheReadInputTokens ?? messageUsage.cacheReadTokens);
  const cacheTokens = cacheCreationTokens + cacheReadTokens;
  const inputTokens = directInputTokens + cacheTokens;
  const outputTokens = readNumber(messageUsage.output_tokens ?? messageUsage.outputTokens);
  const contextWindow = parseInt(process.env.CONTEXT_WINDOW, 10) || 160000;

  return {
    used: inputTokens + outputTokens,
    total: contextWindow,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    cacheTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

/**
 * Extracts the session's context-window usage from an SDK stream message.
 *
 * Only assistant messages describe the context window: each one reports the
 * prompt its own request carried. The turn-ending `result` is deliberately not
 * a source here — see `extractCumulativeTokenBudget`.
 * @param {Object} sdkMessage - SDK stream message
 * @returns {TokenBudget|null} Token budget object or null
 */
function extractTokenBudget(sdkMessage) {
  if (!sdkMessage || typeof sdkMessage !== 'object') {
    return null;
  }

  // Subagent traffic (parent_tool_use_id set) reports the subagent's own
  // context window, not this session's — surfacing it makes the counter drop
  // to the subagent's number and bounce back on the next main-thread event.
  if (sdkMessage.parent_tool_use_id) {
    return null;
  }

  // Only assistant messages carry Anthropic-shaped usage. System
  // task_progress/task_notification events have a top-level `usage` too, but
  // shaped {total_tokens, tool_uses, duration_ms} — reading Anthropic keys
  // off it yields an all-zero budget that flashes "0" in the composer.
  if (sdkMessage.type !== 'assistant') {
    return null;
  }

  const messageUsage = sdkMessage.message?.usage;
  if (!messageUsage || typeof messageUsage !== 'object') {
    return null;
  }

  return buildTokenBudget(messageUsage);
}

/**
 * Last-resort budget read from a turn's `result` message.
 *
 * `result.usage` and `result.modelUsage` are the turn's *bill*: every request
 * the turn made, summed, including each subagent's. A turn that made four
 * requests therefore reports roughly four times the context the conversation
 * actually holds, so publishing it made the counter leap at the end of a turn
 * and fall back on the next assistant message — worst with subagents running,
 * whose requests inflate the sum without ever entering this session's context.
 *
 * It is still the only usage an SDK build that reports none per assistant
 * message ever emits, so it stays available for the caller to use when a turn
 * produced no assistant budget at all.
 * @param {Object} sdkMessage - SDK stream message
 * @returns {TokenBudget|null} Token budget object or null
 */
function extractCumulativeTokenBudget(sdkMessage) {
  if (!sdkMessage || typeof sdkMessage !== 'object' || sdkMessage.type !== 'result') {
    return null;
  }

  if (sdkMessage.usage && typeof sdkMessage.usage === 'object') {
    return buildTokenBudget(sdkMessage.usage);
  }

  if (!sdkMessage.modelUsage || typeof sdkMessage.modelUsage !== 'object') {
    return null;
  }

  // Fallback for older SDK messages with only modelUsage
  const modelKey = Object.keys(sdkMessage.modelUsage)[0];
  const modelData = sdkMessage.modelUsage[modelKey];

  if (!modelData || typeof modelData !== 'object') {
    return null;
  }

  const inputTokens = readNumber(modelData.cumulativeInputTokens ?? modelData.inputTokens);
  const outputTokens = readNumber(modelData.cumulativeOutputTokens ?? modelData.outputTokens);
  const totalUsed = inputTokens + outputTokens;
  const contextWindow = parseInt(process.env.CONTEXT_WINDOW, 10) || 160000;

  return {
    used: totalUsed,
    total: contextWindow,
    inputTokens,
    outputTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

// Tool calls that leave work running past the end of a turn. Bash only counts
// when it is explicitly backgrounded; the rest defer or watch work by nature.
const DEFERRED_WORK_TOOLS = new Set(['Monitor', 'ScheduleWakeup', 'CronCreate', 'TaskCreate']);

/**
 * Detects tool calls that keep working after the turn's `result` arrives.
 *
 * Only turns that start background work need their CLI process held open; every
 * other turn can let it exit immediately, as it did before the hold existed.
 *
 * @param {Object} sdkMessage - SDK stream message
 * @returns {boolean} True when the message launches work that outlives the turn
 */
function startsBackgroundWork(sdkMessage) {
  const content = sdkMessage?.message?.content;
  if (!Array.isArray(content)) {
    return false;
  }

  return content.some((block) => {
    if (block?.type !== 'tool_use') {
      return false;
    }
    if (block.name === 'Bash') {
      return block.input?.run_in_background === true;
    }
    return DEFERRED_WORK_TOOLS.has(block.name);
  });
}

/**
 * Builds the SDK user messages for one turn.
 *
 * Always returns SDKUserMessage records rather than a bare string: a string
 * prompt makes the SDK flag the query as single-turn and close stdin the moment
 * the turn's `result` arrives, which kills the CLI's background tasks. Plain
 * text turns carry string content; turns with image attachments carry the
 * prompt text plus one base64 `image` block per attachment (read from the
 * global `~/.cloudcli/assets` folder).
 *
 * @param {string} command - User prompt
 * @param {Array} images - Image descriptors ({ path, name?, mimeType? })
 * @param {Array} files - Non-image attachment descriptors
 * @param {string} cwd - Project working directory attachment paths resolve against
 * @returns {Promise<Array<Object>>} SDKUserMessage records for the turn
 */
async function buildPromptMessages(command, images, files, cwd) {
  const promptWithFiles = appendFilesInputTag(command, files);
  const content = normalizeImageDescriptors(images).length === 0
    ? promptWithFiles
    : await buildClaudeUserContent(promptWithFiles, images, cwd);

  return [{
    type: 'user',
    message: {
      role: 'user',
      content
    },
    parent_tool_use_id: null,
    timestamp: new Date().toISOString()
  }];
}

/**
 * Wraps prompt messages in an async iterable that yields them and then parks.
 *
 * The SDK closes the CLI's stdin as soon as its input iterable is exhausted (and
 * immediately on `result` for string prompts). The CLI reads that EOF as the end
 * of the run and kills anything still going in the background, so the iterable
 * has to stay pending until we actually want the process gone.
 *
 * 멈춰 있는 동안 `push` 로 같은 stdin 에 글을 하나 더 쓴다. 턴 도중 보낸 글이 실행이
 * 끝나기를 기다리지 않고 돌고 있는 CLI 에 닿는 길(끼워 넣기)이다. `release` 뒤의 push 는
 * 거절한다 — CLI 가 이미 내려가는 중이라 읽지 않는다.
 *
 * @param {Array<Object>} messages - SDKUserMessage records to send
 * @returns {{ stream: AsyncIterable, release: () => void, push: (message: Object) => boolean }}
 */
function createHeldPromptStream(messages) {
  // push 됐지만 아직 CLI 로 넘기지 않은 글.
  const pending = [];
  let released = false;
  // 멈춰 있는 생성기를 push 나 release 로 깨운다.
  let wake = null;

  const release = () => {
    released = true;
    wake?.();
  };

  const push = (message) => {
    if (released) {
      return false;
    }
    pending.push(message);
    wake?.();
    return true;
  };

  const stream = (async function* () {
    // 턴의 원래 글은 끼워 넣기와 상관없이 언제나 먼저 나간다.
    for (const message of messages) {
      yield message;
    }
    for (;;) {
      while (pending.length > 0 && !released) {
        yield pending.shift();
      }
      // Keeps stdin open — the CLI stays alive until release() is called.
      if (released) {
        return;
      }
      await new Promise((resolve) => { wake = resolve; });
      wake = null;
    }
  })();

  return { stream, release, push };
}

/**
 * Loads MCP server configurations from Claude's `.claude.json`
 * @param {string} cwd - Current working directory for project-specific configs
 * @returns {Object|null} MCP servers object or null if none found
 */
async function loadMcpConfig(cwd) {
  try {
    const claudeConfigPath = getClaudeConfigFilePath();

    // Check if config file exists
    try {
      await fs.access(claudeConfigPath);
    } catch (error) {
      // File doesn't exist, return null
      // No config file
      return null;
    }

    // Read and parse config file
    let claudeConfig;
    try {
      const configContent = await fs.readFile(claudeConfigPath, 'utf8');
      claudeConfig = JSON.parse(configContent);
    } catch (error) {
      console.error(`Failed to parse ${claudeConfigPath}:`, error.message);
      return null;
    }

    // Extract MCP servers (merge global and project-specific)
    let mcpServers = {};

    // Add global MCP servers
    if (claudeConfig.mcpServers && typeof claudeConfig.mcpServers === 'object') {
      mcpServers = { ...claudeConfig.mcpServers };
      // Global MCP servers loaded
    }

    // Add/override with project-specific MCP servers
    if (claudeConfig.claudeProjects && cwd) {
      const projectConfig = claudeConfig.claudeProjects[cwd];
      if (projectConfig && projectConfig.mcpServers && typeof projectConfig.mcpServers === 'object') {
        mcpServers = { ...mcpServers, ...projectConfig.mcpServers };
        // Project MCP servers merged
      }
    }

    // Return null if no servers found
    if (Object.keys(mcpServers).length === 0) {
      return null;
    }
    return mcpServers;
  } catch (error) {
    console.error('Error loading MCP config:', error.message);
    return null;
  }
}

/**
 * Executes a Claude query using the SDK
 * @param {string} command - User prompt/command
 * @param {Object} options - Query options
 * @param {Object} ws - WebSocket connection
 * @param {Object} context - Provider-scoped model, session, and auth lookups
 * @returns {Promise<void>}
 */
async function queryClaudeSDK(command, options = {}, ws, context) {
  const { sessionId, sessionSummary } = options;
  // Callers pass the stable app session id; the SDK only understands the
  // provider-native id recorded on the session row.
  const providerSessionId = context.resolveProviderSessionId(sessionId);
  // Provider-native id as the SDK reports it (starts as the resume id, or is
  // captured from the stream for brand-new sessions).
  let capturedSessionId = providerSessionId;
  let sessionCreatedSent = false;
  // Process-map key: the app session id when the caller supplied one, else
  // the provider-native id once captured (legacy/direct API callers).
  const sessionKey = () => sessionId || capturedSessionId || null;

  const emitNotification = (event) => {
    notifyUserIfEnabled({
      userId: ws?.userId || null,
      writer: ws,
      event
    });
  };

  // Closes the held stdin stream so the CLI can wind down. Replaced once the
  // stream exists; the finally block calls it no matter how the run ends.
  let releasePromptStream = () => {};
  // 붙잡아 둔 stdin 에 글을 하나 더 쓴다(끼워 넣기). 스트림이 생기기 전과 닫힌 뒤에는 거절한다.
  let pushPromptMessage = () => false;
  // 이 실행에 끼워 넣은 글의 uuid. CLI 는 stdin 에서 읽은 글을 읽는 순간 다시 흘리는데
  // (replay), 그중 이 글들만 화면에 보낸다 — 턴의 원래 글은 이미 화면에 있다.
  const steeredMessageIds = new Set();
  // 끼워 넣었지만 CLI 가 아직 읽지 않은 글. 남아 있으면 `result` 가 와도 실행이 끝나지
  // 않는다 — CLI 가 같은 프로세스에서 다음 턴으로 읽는다.
  const pendingSteerIds = new Set();
  // 읽지 않은 글을 남기고 끝난 턴의 `result`. 다음 턴이 끝내 시작하지 않으면 이것으로 정리한다.
  let deferredSteerResult = null;
  let steerFollowUpTimer = null;
  let idleReleaseTimer = null;
  // Set when a turn starts background work, cleared when the run settles —
  // only turns with work still outstanding hold their process open.
  let backgroundWorkPending = false;
  // 끝났다고 한 번 알렸는지. 그 뒤로 다시 열린 턴의 알림은 "백그라운드 작업 완료"다.
  let completeSentOnce = false;
  // Set once a turn publishes a budget read from an assistant message, so the
  // turn-ending `result` is only mined for usage when nothing better arrived.
  let assistantBudgetSent = false;

  // A new turn supersedes any earlier one still holding this session's process
  // open, so held runs cannot stack up across a conversation.
  if (sessionKey()) {
    getSession(sessionKey())?.releaseInput?.();
  }

  // Arms (or re-arms) the idle countdown that eventually closes stdin.
  const scheduleRelease = () => {
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
    idleReleaseTimer = setTimeout(() => {
      idleReleaseTimer = null;
      releasePromptStream();
    }, BG_WAIT_CEILING_MS);
    // Never let the hold keep the server process alive on its own.
    idleReleaseTimer.unref?.();
  };

  // Hoisted above the try so the catch's cleanup can tell whether this run
  // still owns the activeSessions entry (or was superseded by a newer run).
  let queryInstance = null;

  // 이 실행이 아직 이 세션의 주인인지. 중지했거나 새 실행이 자리를 차지했으면 조용히 물러난다.
  const ownsSession = () => !supersededInstances.has(queryInstance)
    && !(sessionKey() && abortedSessionIds.has(sessionKey()));

  const turnTracker = createClaudeTurnTracker({
    onSettled: (wasOpen) => {
      if (wasOpen && ownsSession()) {
        ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 0 }));
        const notice = {
          userId: ws?.userId || null,
          provider: 'claude',
          sessionId: sessionId || capturedSessionId || null,
          sessionName: sessionSummary
        };
        if (completeSentOnce) {
          notifyBackgroundWorkCompleted(notice);
        } else {
          notifyRunStopped({ ...notice, stopReason: 'completed' });
        }
        completeSentOnce = true;
      }
      if (backgroundWorkPending) {
        // Work started during this turn is still running. Hold the process
        // open so it can finish and report back in a follow-up turn; the
        // ceiling is only a backstop for work that never reports.
        backgroundWorkPending = false;
        scheduleRelease();
      } else {
        // Either nothing was backgrounded, or the background work just
        // reported in — let the CLI exit now, as it always has.
        releasePromptStream();
      }
    },
    // 붙잡아 둔 프로세스에서 작업 보고를 받은 모델이 대화를 이어 간다. 실행을 다시
    // 열라고 알린다. 표시 문자열은 레지스트리의 `RUN_RESUMED_STATUS_TEXT` 와 같다.
    onReopened: () => {
      if (!ownsSession()) return;
      ws.send(createNormalizedMessage({ kind: 'status', text: 'run_resumed', sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
    },
  });

  // 턴이 도는 동안 이 실행에 글을 넣는다. 우선순위 `next` 라 CLI 는 턴을 멈추지 않고
  // 다음 도구 호출 때 읽는다. 그 전에 턴이 끝나면 같은 프로세스에서 다음 턴으로 읽는다.
  // 턴이 끝났다고 이미 알렸으면 거절한다 — 클라이언트가 대기열로 되돌린다.
  const steerIntoTurn = async ({ command: steerCommand, images, files, messageId }) => {
    if (!turnTracker.isOpen() || !ownsSession()) {
      return false;
    }
    const [steerMessage] = await buildPromptMessages(steerCommand, images, files, options.cwd);
    // 첨부를 읽는 사이에 턴이 끝났을 수 있다.
    if (!steerMessage || !turnTracker.isOpen() || !ownsSession()) {
      return false;
    }
    pendingSteerIds.add(messageId);
    steeredMessageIds.add(messageId);
    const pushed = pushPromptMessage({ ...steerMessage, priority: 'next', uuid: messageId });
    if (!pushed) {
      pendingSteerIds.delete(messageId);
      steeredMessageIds.delete(messageId);
    }
    return pushed;
  };

  const cancelSteerFollowUp = () => {
    if (steerFollowUpTimer) {
      clearTimeout(steerFollowUpTimer);
      steerFollowUpTimer = null;
    }
    deferredSteerResult = null;
  };

  // 읽지 않은 글을 남기고 끝난 턴은 CLI 가 그 글로 여는 다음 턴을 기다린다. 보통 곧바로
  // `init` 이 온다. 시간 안에 오지 않으면 미뤄 둔 `result` 로 턴을 끝낸다.
  const awaitSteerFollowUp = (resultMessage) => {
    if (steerFollowUpTimer) {
      clearTimeout(steerFollowUpTimer);
    }
    deferredSteerResult = resultMessage;
    steerFollowUpTimer = setTimeout(() => {
      steerFollowUpTimer = null;
      const deferred = deferredSteerResult;
      deferredSteerResult = null;
      console.warn(`[Claude SDK] 끼워 넣은 글로 다음 턴이 시작되지 않아 실행을 끝냅니다: ${sessionKey()}`);
      pendingSteerIds.clear();
      if (deferred) {
        turnTracker.observe(deferred);
      }
    }, readSteerFollowUpGraceMs());
    steerFollowUpTimer.unref?.();
  };

  try {
    const resolvedModel = await context.resolveResumeModel(sessionId, options.model);
    let effortModels = CLAUDE_PREDEFINED_MODELS;
    try {
      effortModels = await context.getProviderModels();
    } catch (error) {
      console.warn('[Claude SDK] Unable to load provider models for effort validation:', error);
    }

    const sdkOptions = mapCliOptionsToSDK({
      ...options,
      providerSessionId,
      model: resolvedModel || options.model,
      effortModels,
      chartPrompt: readChartPrompt(ws?.userId),
    });

    // 설정 → 스킬에서 끈 스킬. 사용자의 설정 파일은 건드리지 않고 이번 실행에만 끈다.
    const disabledSkills = readDisabledSkills(ws?.userId, 'claude');
    if (disabledSkills.length > 0) {
      sdkOptions.settings = {
        ...(sdkOptions.settings || {}),
        skillOverrides: Object.fromEntries(disabledSkills.map((name) => [name, 'off'])),
      };
    }

    const localContextWindow = readClaudeLocalModel(
      claudeAccountService.resolveAccount(options.claudeAccountId)?.configDir,
    )?.contextWindow;

    const mcpServers = await loadMcpConfig(options.cwd);
    if (mcpServers) {
      sdkOptions.mcpServers = mcpServers;
    }

    // 다른 대화와 주고받는 신호 도구. 묻지 않고 쓰게 허용 목록에도 넣는다 — 이 대화
    // 밖으로는 앱 안의 다른 대화에 글을 넣는 것뿐이다.
    const signalMcp = buildAgentSignalMcpServer(sessionId);
    if (signalMcp) {
      sdkOptions.mcpServers = {
        ...(sdkOptions.mcpServers || {}),
        [AGENT_SIGNAL_MCP_NAME]: { type: 'stdio', ...signalMcp },
      };
      sdkOptions.allowedTools = [
        ...(sdkOptions.allowedTools || []),
        ...AGENT_SIGNAL_TOOL_NAMES.map((tool) => `mcp__${AGENT_SIGNAL_MCP_NAME}__${tool}`),
      ];
    }

    // Every turn uses streaming input so stdin stays open past the turn's
    // `result`. The message list is reusable, but each query attempt needs its
    // own stream because an async generator cannot be replayed once consumed.
    const promptMessages = await buildPromptMessages(command, options.images, options.files, options.cwd);

    // CLI 가 stdin 에서 읽은 글을 읽는 순간 다시 흘리게 한다(`isReplay`). 끼워 넣은 글은
    // 그 메아리가 Claude 가 언제 — 그리고 정말 — 읽었는지 알 유일한 단서다. 아래 루프는
    // 다른 메아리를 모두 버리므로 화면에 달라지는 것은 없다.
    sdkOptions.extraArgs = { ...(sdkOptions.extraArgs || {}), 'replay-user-messages': null };

    sdkOptions.hooks = {
      Notification: [{
        matcher: '',
        hooks: [async (input) => {
          const message = typeof input?.message === 'string' ? input.message : 'Claude requires your attention.';
          // Notifications are app-facing, so they carry the app session id.
          emitNotification(createNotificationEvent({
            provider: 'claude',
            sessionId: sessionId || capturedSessionId || null,
            kind: 'action_required',
            code: 'agent.notification',
            meta: { message, sessionName: sessionSummary },
            severity: 'warning',
            requiresUserAction: true,
            dedupeKey: `claude:hook:notification:${sessionId || capturedSessionId || 'none'}:${message}`
          }));
          return {};
        }]
      }]
    };

    // MCP 서버가 도구 실행 중에 사람에게 입력을 묻는 요청(elicitation). 콜백이 없으면
    // SDK 가 스스로 `decline` 으로 답해, 아무도 못 봤는데 서버는 사람이 거절한 줄 안다.
    // 권한 모드와 상관없이 붙인다. 다만 지켜보는 사람이 없는 실행(agent API, 커밋 메시지
    // 생성)은 `unattended` 로 들어오고, 그때는 붙이지 않아 SDK 가 곧바로 거절하게 둔다.
    if (!options.unattended) {
      sdkOptions.onElicitation = createElicitationHandler({
        ws,
        emitNotification,
        getSessionIds: () => ({
          appSessionId: sessionId || capturedSessionId || null,
          streamSessionId: capturedSessionId || sessionId || null,
        }),
        sessionSummary,
      });
    }

    // Caveat: in 'auto' and 'bypassPermissions' modes the SDK resolves approval
    // at the permission-mode step and skips this callback, so interactive tools
    // (AskUserQuestion, ExitPlanMode) won't reach the UI — the classifier/bypass
    // auto-approves them and the model acts on a generated answer. Move these
    // tools to a PreToolUse hook (runs before the mode check) if we need them
    // to work in those modes.
    sdkOptions.canUseTool = async (toolName, input, context) => {
      const requiresInteraction = TOOLS_REQUIRING_INTERACTION.has(toolName);

      if (!requiresInteraction) {
        if (sdkOptions.permissionMode === 'bypassPermissions') {
          return { behavior: 'allow', updatedInput: input };
        }

        const isDisallowed = (sdkOptions.disallowedTools || []).some(entry =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isDisallowed) {
          return { behavior: 'deny', message: 'Tool disallowed by settings' };
        }

        const isAllowed = (sdkOptions.allowedTools || []).some(entry =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isAllowed) {
          return { behavior: 'allow', updatedInput: input };
        }
      }

      const requestId = createRequestId();
      const expiresAt = new Date(Date.now() + TOOL_APPROVAL_TIMEOUT_MS).toISOString();
      ws.send(createNormalizedMessage({ kind: 'permission_request', requestId, toolName, input, expiresAt, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
      emitNotification(createNotificationEvent({
        provider: 'claude',
        sessionId: sessionId || capturedSessionId || null,
        kind: 'action_required',
        code: 'permission.required',
        meta: { toolName, sessionName: sessionSummary },
        severity: 'warning',
        requiresUserAction: true,
        dedupeKey: `claude:permission:${sessionId || capturedSessionId || 'none'}:${requestId}`
      }));

      const decision = await waitForToolApproval(requestId, {
        signal: context?.signal,
        metadata: {
          // Keyed by the app session id so `chat.subscribe` can look pending
          // approvals up directly; provider id only for legacy callers.
          _sessionId: sessionId || capturedSessionId || null,
          _toolName: toolName,
          _input: input,
          _receivedAt: new Date(),
          _expiresAt: expiresAt,
        },
        onCancel: (reason) => {
          ws.send(createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
        }
      });
      if (!decision) {
        return { behavior: 'deny', message: APPROVAL_TIMED_OUT_MESSAGE };
      }

      if (decision.cancelled) {
        return { behavior: 'deny', message: 'Permission request cancelled' };
      }

      // A client answered. Announce it on the run stream so the replay buffer
      // and every other attached tab drop the prompt — resolving happens over
      // the inbound socket only, so without this a mid-run page refresh
      // replays the `permission_request` with nothing to retract it and the
      // already-answered prompt resurrects.
      ws.send(createNormalizedMessage({ kind: 'permission_resolved', requestId, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));

      if (decision.allow) {
        if (decision.rememberEntry && typeof decision.rememberEntry === 'string') {
          if (!sdkOptions.allowedTools.includes(decision.rememberEntry)) {
            sdkOptions.allowedTools.push(decision.rememberEntry);
          }
          if (Array.isArray(sdkOptions.disallowedTools)) {
            sdkOptions.disallowedTools = sdkOptions.disallowedTools.filter(entry => entry !== decision.rememberEntry);
          }
        }
        return { behavior: 'allow', updatedInput: decision.updatedInput ?? input };
      }

      return { behavior: 'deny', message: decision.message ?? 'User denied tool use' };
    };

    // 테스트는 CLI 없이 정해 둔 스트림으로 실행을 몬다.
    const createQuery = context.createQuery ?? query;
    let heldPrompt = createHeldPromptStream(promptMessages);
    releasePromptStream = heldPrompt.release;
    pushPromptMessage = heldPrompt.push;
    try {
      queryInstance = createQuery({
        prompt: heldPrompt.stream,
        options: sdkOptions
      });
    } catch (hookError) {
      // Older/newer SDK versions may not accept hook shapes yet.
      // Keep notification behavior operational via runtime events even if hook registration fails.
      console.warn('Failed to initialize Claude query with hooks, retrying without hooks:', hookError?.message || hookError);
      delete sdkOptions.hooks;
      // Discard the abandoned stream and build a fresh one for the retry.
      heldPrompt.release();
      heldPrompt = createHeldPromptStream(promptMessages);
      releasePromptStream = heldPrompt.release;
      pushPromptMessage = heldPrompt.push;
      queryInstance = createQuery({
        prompt: heldPrompt.stream,
        options: sdkOptions
      });
    }

    // Track the query instance for abort capability
    if (sessionKey()) {
      addSession(sessionKey(), queryInstance, ws, releasePromptStream, steerIntoTurn);
    }

    // Process streaming messages
    console.log('Starting async generator loop for session:', capturedSessionId || 'NEW');
    for await (const message of queryInstance) {
      // Capture session ID from first message
      if (message.session_id && !capturedSessionId) {

        capturedSessionId = message.session_id;
        addSession(sessionKey(), queryInstance, ws, releasePromptStream, steerIntoTurn);

        // Set session ID on writer
        if (ws.setSessionId && typeof ws.setSessionId === 'function') {
          ws.setSessionId(capturedSessionId);
        }

        // Send session-created event only once for sessions with nothing to resume
        if (!providerSessionId && !sessionCreatedSent) {
          sessionCreatedSent = true;
          ws.send(createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, sessionId: capturedSessionId, provider: 'claude' }));
        }
      } else {
        // session_id already captured
      }

      // Subscription usage windows only arrive when a limit changes, and there
      // is no way to ask for them later, so each one is banked as it passes.
      // It has no transcript representation — the normalizer below would drop
      // it on the floor — hence the early continue.
      if (message.type === 'rate_limit_event') {
        claudeRateLimitService.record(message.rate_limit_info);
        continue;
      }

      // 끼워 넣은 글로 CLI 가 다음 턴을 시작했다. 그 턴의 `result` 가 실행을 끝낸다.
      if (steerFollowUpTimer && message.type === 'system' && message.subtype === 'init') {
        cancelSteerFollowUp();
      }

      // CLI 가 stdin 에서 읽은 글의 메아리(`extraArgs` 참고). 끼워 넣은 글만 보내고 나머지
      // (턴의 원래 글 등)는 버린다. 하위 에이전트 프롬프트 메아리는 replay 가 아니라 아래에서 걸러진다.
      if (message.type === 'user' && message.isReplay === true) {
        const echoedId = typeof message.uuid === 'string' ? message.uuid : '';
        pendingSteerIds.delete(echoedId);
        if (steeredMessageIds.has(echoedId)) {
          if (steerFollowUpTimer && pendingSteerIds.size === 0) {
            cancelSteerFollowUp();
          }
          // Claude 가 읽은 자리에, 실행을 보는 모든 탭에 보인다.
          for (const steered of context.normalizeMessage(transformMessage(message), capturedSessionId || sessionId || null)) {
            // 턴 도중 읽은 글은 기록에 그 턴의 attachment 로 남아 고치기 기준점이 아니다.
            delete steered.transcriptAnchorId;
            ws.send(steered);
          }
        }
        continue;
      }

      // `result` 는 답과 사용량을 모두 내보낸 뒤에 넘긴다 — 끝났다는 알림이 마지막이어야 한다.
      if (message.type !== 'result') {
        turnTracker.observe(message);
      }

      // Transform and normalize message via adapter
      const transformedMessage = transformMessage(message);
      const sid = capturedSessionId || sessionId || null;

      // Use adapter to normalize SDK events into NormalizedMessage[]
      const normalized = context.normalizeMessage(transformedMessage, sid);
      for (const msg of normalized) {
        // Preserve parentToolUseId from SDK wrapper for subagent tool grouping
        if (transformedMessage.parentToolUseId && !msg.parentToolUseId) {
          msg.parentToolUseId = transformedMessage.parentToolUseId;
        }
        if (isSubagentPromptEcho(msg)) {
          continue;
        }
        ws.send(msg);
      }

      // Extract and send token budget updates from assistant usage payloads,
      // falling back to the turn's cumulative bill only for SDK builds that
      // report no per-assistant usage at all.
      const tokenBudgetData = extractTokenBudget(message)
        || (assistantBudgetSent ? null : extractCumulativeTokenBudget(message));
      if (tokenBudgetData) {
        if (message.type === 'assistant') {
          assistantBudgetSent = true;
        }
        if (localContextWindow) {
          tokenBudgetData.total = localContextWindow;
        }
        ws.send(createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget: tokenBudgetData, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
      }

      if (startsBackgroundWork(message)) {
        backgroundWorkPending = true;
      }

      if (message.type === 'result') {
        // 아직 할 일이 남았으면 여기서 끝나지 않는다. 끝내 소식이 없을 때
        // 프로세스가 남지 않게 시간 제한을 걸어 둔다.
        scheduleRelease();
        const abortPending = sessionKey() ? abortedSessionIds.has(sessionKey()) : false;
        if (pendingSteerIds.size > 0 && !abortPending) {
          // 다음 도구 호출 전에 턴이 끝나 끼워 넣은 글이 CLI 안에 아직 남아 있다. CLI 는
          // 같은 프로세스에서 그 글로 다음 턴을 돌린다. 클라이언트에게는 아직 끝난 것이 아니다.
          awaitSteerFollowUp(message);
        } else {
          turnTracker.observe(message);
        }
      } else if (idleReleaseTimer) {
        // Background activity after the turn — push the countdown back out.
        scheduleRelease();
      }
    }

    // Clean up session on completion — only while this run still owns the map
    // entry. A superseding run may have replaced it, and deleting here would
    // strand that run.
    if (sessionKey() && getSession(sessionKey())?.instance === queryInstance) {
      removeSession(sessionKey());
    }

    // A superseded run winds down silently: the map entry, the abort flag,
    // and all client-facing events belong to the run that replaced it.
    const superseded = supersededInstances.has(queryInstance);

    // Send the terminal completion event — skipped for aborted runs, whose
    // terminal `complete` (aborted: true) was already sent by abort-session, and
    // for runs that already reported completion when their `result` arrived.
    const wasAborted = !superseded && sessionKey() ? abortedSessionIds.delete(sessionKey()) : false;
    turnTracker.dispose();
    if (turnTracker.isOpen() && !superseded) {
      if (!wasAborted) {
        ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 0 }));
      }
      notifyRunStopped({
        userId: ws?.userId || null,
        provider: 'claude',
        sessionId: sessionId || capturedSessionId || null,
        sessionName: sessionSummary,
        stopReason: wasAborted ? 'aborted' : 'completed'
      });
    }
    // Complete

  } catch (error) {
    // Clean up session on error — only while this run still owns the map entry
    // (a superseding run may have replaced it).
    if (sessionKey() && getSession(sessionKey())?.instance === queryInstance) {
      removeSession(sessionKey());
    }

    if (supersededInstances.has(queryInstance)) {
      // Interrupted because a newer run took over this session id; that run
      // owns the abort flag and all further client-facing events.
      console.log(`SDK run superseded for session ${sessionKey()}: ${error?.message || error}`);
      return;
    }

    const wasAborted = sessionKey() ? abortedSessionIds.delete(sessionKey()) : false;
    if (wasAborted) {
      // The abort already produced the terminal complete; a generator throw
      // caused by interrupt() is expected noise, not a user-facing error.
      console.log(`SDK run stopped after abort for session ${sessionKey()}: ${error?.message || error}`);
      return;
    }

    console.error('SDK query error:', error);

    // Check if Claude CLI is installed for a clearer error message
    const installed = await context.isProviderInstalled();
    const errorContent = !installed
      ? 'Claude Code is not installed. Please install it first: https://docs.anthropic.com/en/docs/claude-code'
      : error.message;

    // Send error to WebSocket, then the terminal complete. A run that already
    // reported completion and then failed during its post-turn hold still
    // surfaces the error, but must not emit a second terminal complete.
    ws.send(createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
    if (turnTracker.isOpen()) {
      ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 1 }));
    }
    notifyRunFailed({
      userId: ws?.userId || null,
      provider: 'claude',
      sessionId: sessionId || capturedSessionId || null,
      sessionName: sessionSummary,
      error
    });
  } finally {
    turnTracker.dispose();
    cancelSteerFollowUp();
    // Always close stdin — otherwise an aborted or failed run leaves the CLI
    // process (and its MCP servers) alive until the server exits.
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
    releasePromptStream();
  }
}

/**
 * Aborts an active SDK session
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session was aborted, false if not found
 */
async function abortClaudeSDKSession(sessionId) {
  const session = getSession(sessionId);

  if (!session) {
    console.log(`Session ${sessionId} not found`);
    return false;
  }

  try {
    console.log(`Aborting SDK session: ${sessionId}`);

    // Mark before interrupting so the run loop knows not to emit its own
    // terminal complete (the abort handler sends the aborted one).
    abortedSessionIds.add(sessionId);

    // Call interrupt() on the query instance
    await session.instance.interrupt();

    // Release the held stdin stream; without this the CLI stays up for the rest
    // of the post-turn hold even though the user cancelled.
    session.releaseInput?.();

    // Update session status
    session.status = 'aborted';

    // Clean up session
    removeSession(sessionId);

    return true;
  } catch (error) {
    if (isClaudeProcessExitError(error)) {
      // The CLI exited while interrupt() was in flight (SIGTERM from the SDK's
      // own teardown, or the server shutting down). The run is stopped, which
      // is what abort wanted. Keep the abort flag: the run loop consumes it
      // and stays quiet instead of reporting an error.
      console.log(`SDK session ${sessionId} ended during abort: ${error.message}`);
      session.releaseInput?.();
      session.status = 'aborted';
      if (getSession(sessionId) === session) {
        removeSession(sessionId);
      }
      return true;
    }
    console.error(`Error aborting session ${sessionId}:`, error);
    // The run keeps going; let it emit its own terminal complete.
    abortedSessionIds.delete(sessionId);
    return false;
  }
}

/**
 * 세션의 실행 중인 턴에 사용자 글을 끼워 넣는다(steering). Claude 는 다음 도구 호출 때
 * 읽고 멈추지 않고 이어 간다. 그 전에 턴이 끝나면 같은 프로세스의 다음 턴에서 읽고, 그때까지
 * 실행은 끝났다고 알리지 않는다.
 *
 * 세션에 살아 있는 실행이 없거나 턴이 끝났다고 이미 알렸으면 false — 그 글은 새 턴으로만
 * 보낼 수 있고, 그것은 호출한 쪽의 몫이다.
 * @param {string} sessionId - App session identifier
 * @param {string} command - 글 내용
 * @param {Object} options - `images`, `files`(검증된 첨부)와 `messageId`(UUID)
 * @returns {Promise<boolean>} CLI 로 넘겼으면 true
 */
async function steerClaudeSDKSession(sessionId, command, options = {}) {
  const session = getSession(sessionId);
  if (!session || session.status !== 'active' || !session.steerInput) {
    return false;
  }
  const messageId = typeof options.messageId === 'string' && options.messageId
    ? options.messageId
    : crypto.randomUUID();
  return session.steerInput({ command, images: options.images, files: options.files, messageId });
}

/**
 * Checks if an SDK session is currently active
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session is active
 */
function isClaudeSDKSessionActive(sessionId) {
  const session = getSession(sessionId);
  return session && session.status === 'active';
}

/**
 * Gets all active SDK session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getActiveClaudeSDKSessions() {
  return getAllSessions();
}

/**
 * Get pending tool approvals for a specific session.
 * @param {string} sessionId - The session ID
 * @returns {Array} Array of pending permission request objects
 */
function getPendingApprovalsForSession(sessionId) {
  const pending = [];
  for (const [requestId, resolver] of pendingToolApprovals.entries()) {
    if (resolver._sessionId === sessionId) {
      pending.push({
        requestId,
        toolName: resolver._toolName || 'UnknownTool',
        input: resolver._input,
        context: resolver._context,
        sessionId,
        receivedAt: resolver._receivedAt || new Date(),
        expiresAt: resolver._expiresAt,
      });
    }
  }
  return pending;
}

/**
 * Reconnect a session's WebSocketWriter to a new raw WebSocket.
 * Called when client reconnects (e.g. page refresh) while SDK is still running.
 * @param {string} sessionId - The session ID
 * @param {Object} newRawWs - The new raw WebSocket connection
 * @returns {boolean} True if writer was successfully reconnected
 */
function reconnectSessionWriter(sessionId, newRawWs) {
  const session = getSession(sessionId);
  if (!session?.writer?.updateWebSocket) return false;
  session.writer.updateWebSocket(newRawWs);
  console.log(`[RECONNECT] Writer swapped for session ${sessionId}`);
  return true;
}

export const claudeRuntime = {
  run: queryClaudeSDK,
  abort: abortClaudeSDKSession,
  steer: steerClaudeSDKSession,
  permissions: {
    resolve: resolveToolApproval,
    listPending: getPendingApprovalsForSession,
  },
};

// Export public API
export {
  queryClaudeSDK,
  matchesToolPermission,
  abortClaudeSDKSession,
  steerClaudeSDKSession,
  isClaudeSDKSessionActive,
  getActiveClaudeSDKSessions,
  resolveToolApproval,
  getPendingApprovalsForSession,
  reconnectSessionWriter,
  extractTokenBudget,
  extractCumulativeTokenBudget
};
