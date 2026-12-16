/**
 * OpenAI Codex SDK Integration
 * =============================
 *
 * This module provides integration with the OpenAI Codex SDK for non-interactive
 * chat sessions. It mirrors the Claude runtime adapter for consistency.
 *
 * ## Usage
 *
 * - codexRuntime.run(command, options, writer, context) - Execute a streamed prompt
 * - codexRuntime.abort(sessionId) - Cancel an active session
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';

import { Codex } from '@openai/codex-sdk';
import type { ModelReasoningEffort, Thread, ThreadOptions } from '@openai/codex-sdk';

import {
  appendFilesInputTag,
  buildCodexInputItems,
  describeGeneratedImage,
  getCodexGeneratedImagesDir,
  isImageAttachmentDescriptor,
  normalizeImageDescriptors,
  createCompleteMessage,
  createNormalizedMessage,
} from '@/shared/index.js';
import { roomsDb } from '@/modules/database/index.js';
import { notifyRunFailed, notifyRunStopped } from '@/modules/notifications/index.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { AGENT_SIGNAL_MCP_NAME, buildAgentSignalMcpServer, buildSelfAddressLineForSession } from '@/modules/providers/services/signal-address.service.js';
import type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/index.js';
import { readChartPrompt } from '@/modules/providers/services/chart-settings.service.js';
import { readDisabledSkills } from '@/modules/providers/services/disabled-skills.service.js';
import { appendAppInstructions, CODEX_APP_PROMPT } from '@/shared/schedule-time.js';

/**
 * 이 서버가 뜬 뒤 앱 안내를 붙여 보낸 Codex 스레드. 새 스레드는 developer
 * instructions 로 받으므로, 이어가는 스레드에만 한 번 붙인다. 그때의 차트 안내를
 * 함께 적어 두고, 설정이 바뀌어 달라지면 다시 붙인다.
 */
const appPromptSentToThreads = new Map<string, string>();

type ActiveCodexSession = {
  thread: Thread;
  codex: Codex;
  status: 'running' | 'aborted' | 'completed';
  abortController: AbortController;
  startedAt: string;
};

const activeCodexSessions = new Map<string, ActiveCodexSession>();

/**
 * Item types whose in-flight updates are worth showing. These are the ones a
 * user waits on — a shell command's output, an MCP call, and the running plan.
 */
const PROGRESSIVE_CODEX_ITEM_TYPES = new Set(['command_execution', 'mcp_tool_call', 'todo_list']);

function readUsageNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractCodexTokenBudget(event: AnyRecord) {
  const info = event?.info || event?.payload?.info || event?.usage?.info;
  const usage = info?.total_token_usage || event?.usage?.total_token_usage || event?.usage;
  if (!usage || typeof usage !== 'object') {
    return null;
  }

  const inputTokens = readUsageNumber(usage.input_tokens);
  const outputTokens = readUsageNumber(usage.output_tokens);
  const used = readUsageNumber(usage.total_tokens) || inputTokens + outputTokens;

  return {
    used,
    total: readUsageNumber(info?.model_context_window || event?.usage?.model_context_window) || 200000,
    inputTokens,
    outputTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

/**
 * Takes the pictures Codex's built-in `image_gen` tool saved during this run,
 * recording every file it looks at so no file is examined twice.
 *
 * Watching the folder is the only live signal there is. Checked against
 * codex-cli 0.153: a generation emits no SDK item at all, and the sentence
 * naming the saved path — which the recorded transcript does carry — never
 * reaches the streamed events either. A run that drew a picture emitted only
 * an `agent_message` and `turn.completed` around it.
 *
 * Files older than the run belong to earlier turns of a resumed thread, so
 * they are passed over; history shows those. They are still recorded as seen,
 * because otherwise every remaining event of the turn would stat them again.
 */
async function takeNewGeneratedImages(threadId: string, runStartedAtMs: number, seen: Set<string>) {
  const folder = path.join(getCodexGeneratedImagesDir(), threadId);
  // readdir order is unspecified, so two pictures drawn in one turn would
  // otherwise reach the transcript in an arbitrary order.
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  const fileNames = entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();

  const images = [];
  for (const name of fileNames) {
    const filePath = path.join(folder, name);
    if (seen.has(filePath)) {
      continue;
    }
    seen.add(filePath);

    const image = describeGeneratedImage(filePath);
    if (!isImageAttachmentDescriptor(image)) {
      continue;
    }
    const mtimeMs = await fs.stat(filePath).then((stats) => stats.mtimeMs, () => 0);
    if (mtimeMs >= runStartedAtMs) {
      images.push(image);
    }
  }
  return images;
}

/**
 * Transform Codex SDK event to WebSocket message format
 * @param {object} event - SDK event
 * @returns {object} - Transformed event for WebSocket
 */
function transformCodexEvent(event: AnyRecord): AnyRecord {
  // Map SDK event types to a consistent format
  switch (event.type) {
    case 'item.started':
    case 'item.updated':
    case 'item.completed':
      const item = event.item;
      if (!item) {
        return { type: event.type, item: null };
      }

      // `itemId` is the SDK's stable per-item id. Carrying it through means an
      // in-progress row and its later completion normalize to the same message
      // id, so the client updates one transcript entry instead of appending a
      // new one for every progress tick.
      switch (item.type) {
        case 'agent_message':
          return {
            type: 'item',
            itemType: 'agent_message',
            itemId: item.id,
            message: {
              role: 'assistant',
              content: item.text
            }
          };

        case 'reasoning':
          return {
            type: 'item',
            itemType: 'reasoning',
            itemId: item.id,
            message: {
              role: 'assistant',
              content: item.text,
              isReasoning: true
            }
          };

        case 'command_execution':
          return {
            type: 'item',
            itemType: 'command_execution',
            itemId: item.id,
            command: item.command,
            output: item.aggregated_output,
            exitCode: item.exit_code,
            status: item.status
          };

        case 'file_change':
          return {
            type: 'item',
            itemType: 'file_change',
            itemId: item.id,
            changes: item.changes,
            status: item.status
          };

        case 'mcp_tool_call':
          return {
            type: 'item',
            itemType: 'mcp_tool_call',
            itemId: item.id,
            server: item.server,
            tool: item.tool,
            arguments: item.arguments,
            result: item.result,
            error: item.error,
            status: item.status
          };

        case 'web_search':
          return {
            type: 'item',
            itemType: 'web_search',
            itemId: item.id,
            query: item.query
          };

        case 'todo_list':
          return {
            type: 'item',
            itemType: 'todo_list',
            itemId: item.id,
            items: item.items
          };

        case 'error':
          return {
            type: 'item',
            itemType: 'error',
            itemId: item.id,
            message: {
              role: 'error',
              content: item.message
            }
          };

        default:
          return {
            type: 'item',
            itemType: item.type,
            itemId: item.id,
            item: item
          };
      }

    case 'turn.started':
      return {
        type: 'turn_started'
      };

    case 'turn.completed':
      return {
        type: 'turn_complete',
        usage: event.usage
      };

    case 'turn.failed':
      return {
        type: 'turn_failed',
        error: event.error
      };

    case 'thread.started':
      return {
        type: 'thread_started',
        threadId: event.thread_id || event.id
      };

    case 'error':
      return {
        type: 'error',
        message: event.message
      };

    default:
      return {
        type: event.type,
        data: event
      };
  }
}

/**
 * Map permission mode to Codex SDK options
 * @param {string} permissionMode - 'default', 'acceptEdits', 'bypassPermissions', or 'readOnly'
 * @returns {object} - { sandboxMode, approvalPolicy }
 */
function mapPermissionModeToCodexOptions(permissionMode: string): Pick<ThreadOptions, 'sandboxMode' | 'approvalPolicy'> {
  switch (permissionMode) {
    case 'acceptEdits':
      return {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'never'
      };
    case 'bypassPermissions':
      return {
        sandboxMode: 'danger-full-access',
        approvalPolicy: 'never'
      };
    // A team-room participant working alongside others: it may read and run
    // commands but must not change the shared folder.
    case 'readOnly':
      return {
        sandboxMode: 'read-only',
        approvalPolicy: 'never'
      };
    case 'default':
    default:
      return {
        sandboxMode: 'workspace-write',
        // Current Codex CLI versions reject the retired `untrusted` policy.
        // Keep sandboxing enabled; exec cannot grant interactive approval requests.
        approvalPolicy: 'on-request'
      };
  }
}

/**
 * Execute a Codex query with streaming
 * @param {string} command - The prompt to send
 * @param {object} options - Options including cwd, sessionId, model, permissionMode
 * @param {WebSocket|object} ws - WebSocket connection or response writer
 */
async function queryCodex(
  command: string,
  options: AnyRecord = {},
  ws: ProviderRuntimeWriter,
  context: ProviderRuntimeContext,
) {
  const {
    sessionId,
    sessionSummary,
    cwd,
    projectPath,
    model,
    effort,
    images,
    files,
    permissionMode = 'default'
  } = options;

  // Callers pass the stable app session id; the SDK resumes threads with the
  // provider-native id recorded on the session row.
  const providerSessionId = context.resolveProviderSessionId(sessionId);

  const resolvedModel = await context.resolveResumeModel(sessionId, model);

  const workingDirectory = cwd || projectPath || process.cwd();

  if (command.trim() === COMPACT_COMMAND) {
    await compactCodexThread(providerSessionId, sessionId, workingDirectory, ws);
    return;
  }

  const { sandboxMode, approvalPolicy } = mapPermissionModeToCodexOptions(permissionMode);
  const catalog = await context.getProviderModels();
  const selectedModel = catalog.OPTIONS.find((option) => option.value === resolvedModel) || null;
  const allowedEfforts = selectedModel?.effort?.values?.map((value) => value.value) || [];
  const resolvedEffort = typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort as ModelReasoningEffort
    : undefined;

  // 앱 예약·신호 쓰는 법. 룸 참가자는 룸 프롬프트가 따로 알려 주므로 주지 않는다.
  const inRoom = Boolean(sessionId && roomsDb.getParticipantBySession(sessionId));
  const selfAddressLine = inRoom ? null : buildSelfAddressLineForSession(sessionId);
  const chartPrompt = readChartPrompt(ws?.userId);
  const codexAppPrompt = [CODEX_APP_PROMPT, selfAddressLine, `\n${chartPrompt}`].filter(Boolean).join('\n');

  let codex: Codex;
  let thread: Thread;
  // Provider-native thread id (starts as the resume id, or is captured from
  // the stream for brand-new sessions).
  let capturedSessionId = providerSessionId;
  let sessionCreatedSent = false;
  let terminalFailure: { message: string } | null = null;
  // Codex surfaces API failures as streamed error items/turn.failed events, and
  // then the SDK also throws "Codex Exec exited with code N: <stderr>" once the
  // process dies. Showing both means the rendered error is followed by a raw
  // stderr dump of unrelated CLI log lines, so the thrown wrapper is dropped
  // when the stream already reported the failure.
  let errorSurfaced = false;
  const abortController = new AbortController();
  // Session-map key: the app session id when the caller supplied one, else
  // the provider-native thread id once captured (legacy/direct API callers).
  const sessionKey = () => sessionId || capturedSessionId || null;
  // Pictures image_gen drops during this run; see takeNewGeneratedImages.
  const runStartedAtMs = Date.now();
  const seenGeneratedImages = new Set<string>();

  try {
    // 다른 대화와 주고받는 신호 도구. 룸 참가자도 붙인다(룸 주소로 주고받는다).
    const signalMcp = buildAgentSignalMcpServer(sessionId);
    const codexConfig: Record<string, unknown> = {};
    if (!inRoom) {
      codexConfig.developer_instructions = codexAppPrompt;
    }
    if (signalMcp) {
      codexConfig.mcp_servers = { [AGENT_SIGNAL_MCP_NAME]: signalMcp };
    }
    // 설정 → 스킬에서 끈 스킬. 사용자의 config.toml 은 건드리지 않고 이번 실행에만 끈다.
    const disabledSkills = readDisabledSkills(ws?.userId, 'codex');
    if (disabledSkills.length > 0) {
      codexConfig.skills = { config: disabledSkills.map((name) => ({ name, enabled: false })) };
    }
    codex = new Codex(Object.keys(codexConfig).length > 0 ? { config: codexConfig as never } : {});

    const threadOptions: ThreadOptions = {
      workingDirectory,
      skipGitRepoCheck: true,
      sandboxMode,
      approvalPolicy,
      model: resolvedModel,
      modelReasoningEffort: resolvedEffort,
    };

    if (providerSessionId) {
      thread = codex.resumeThread(providerSessionId, threadOptions);
    } else {
      thread = codex.startThread(threadOptions);
    }

    const registerSession = (id: string | null) => {
      if (!id) {
        return;
      }
      activeCodexSessions.set(id, {
        thread,
        codex,
        status: 'running',
        abortController,
        startedAt: new Date().toISOString()
      });
    };

    if (sessionKey()) {
      registerSession(sessionKey());
    }

    // Execute with streaming. Turns with image attachments send structured
    // input items so Codex reads the images from their local asset paths.
    // 이어가는 대화는 developer instructions 를 새로 받지 않는다. 서버가 뜬 뒤
    // 그 대화의 첫 글에 한 번 안내를 붙인다(기록에서는 숨긴다).
    const resumeKey = providerSessionId && !inRoom ? providerSessionId : null;
    const promptWithApp = resumeKey && appPromptSentToThreads.get(resumeKey) !== chartPrompt
      ? appendAppInstructions(command, codexAppPrompt)
      : command;
    if (resumeKey) {
      appPromptSentToThreads.set(resumeKey, chartPrompt);
    }
    const promptWithFiles = appendFilesInputTag(promptWithApp, files);
    const turnInput = normalizeImageDescriptors(images).length > 0
      ? buildCodexInputItems(promptWithFiles, images, workingDirectory)
      : promptWithFiles;
    const streamedTurn = await thread.runStreamed(turnInput, {
      signal: abortController.signal
    });

    for await (const event of streamedTurn.events) {
      // Capture thread/session id lazily from the stream (Codex emits this asynchronously).
      if (event.type === 'thread.started') {
        const discoveredSessionId = event.thread_id || null;
        if (discoveredSessionId && !capturedSessionId) {
          capturedSessionId = discoveredSessionId;
          // 새 스레드는 developer instructions 로 이미 안내를 받았다.
          appPromptSentToThreads.set(discoveredSessionId, chartPrompt);
          registerSession(sessionKey());

          if (ws.setSessionId && typeof ws.setSessionId === 'function') {
            ws.setSessionId(capturedSessionId);
          }

          if (!providerSessionId && !sessionCreatedSent) {
            sessionCreatedSent = true;
            sendMessage(ws, createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, sessionId: capturedSessionId, provider: 'codex' }));
          }
        }
      }

      // Check if session was aborted
      if (abortController.signal.aborted) {
        break;
      }
      if (sessionKey()) {
        const session = activeCodexSessions.get(sessionKey() || '');
        if (session?.status === 'aborted') {
          break;
        }
      }

      // Progress events used to be dropped, so a long shell command or a
      // growing plan showed nothing until it finished. They are forwarded now;
      // every item carries a stable id, so the client replaces the row it
      // already has rather than stacking a new one per tick. Text items are
      // still skipped mid-flight because assistant prose arrives through the
      // separate streaming path.
      if (
        (event.type === 'item.started' || event.type === 'item.updated')
        && !PROGRESSIVE_CODEX_ITEM_TYPES.has(event.item?.type)
      ) {
        continue;
      }

      // Looked for before the event is forwarded so the picture lands above
      // the reply that describes it, the way Codex's own UI orders them.
      if ((event.type === 'item.completed' || event.type === 'turn.completed') && capturedSessionId) {
        const images = await takeNewGeneratedImages(capturedSessionId, runStartedAtMs, seenGeneratedImages);
        if (images.length > 0) {
          sendMessage(ws, createNormalizedMessage({
            kind: 'text',
            role: 'assistant',
            content: '',
            images,
            sessionId: capturedSessionId,
            provider: 'codex',
          }));
        }
      }

      const transformed = transformCodexEvent(event);
      if (transformed.type === 'error' || transformed.itemType === 'error') {
        errorSurfaced = true;
      }

      // Normalize the transformed event into NormalizedMessage(s) via adapter
      const normalizedMsgs = context.normalizeMessage(transformed, capturedSessionId || sessionId || null);
      for (const msg of normalizedMsgs) {
        sendMessage(ws, msg);
      }

      if (event.type === 'turn.failed' && !terminalFailure) {
        terminalFailure = event.error || new Error('Turn failed');
        errorSurfaced = true;
        // Notifications are app-facing, so they carry the app session id.
        notifyRunFailed({
          userId: ws?.userId || null,
          provider: 'codex',
          sessionId: sessionId || capturedSessionId || null,
          sessionName: sessionSummary,
          error: terminalFailure
        });
      }

      // Extract and send token usage if available (normalized to match Claude format)
      if (event.type === 'turn.completed') {
        const tokenBudget = extractCodexTokenBudget(event);
        if (tokenBudget) {
          sendMessage(ws, createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget, sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
        }
      }
    }

    // Send the terminal completion event — skipped for aborted runs, whose
    // terminal `complete` (aborted: true) was already sent by abort-session.
    const runSession = activeCodexSessions.get(sessionKey() || '');
    const runAborted = runSession?.status === 'aborted' || abortController.signal.aborted;
    if (!runAborted) {
      sendMessage(ws, createCompleteMessage({
        provider: 'codex',
        sessionId: capturedSessionId || sessionId || null,
        actualSessionId: capturedSessionId || thread.id || sessionId || null,
        exitCode: terminalFailure ? 1 : 0,
      }));
      if (!terminalFailure) {
        notifyRunStopped({
          userId: ws?.userId || null,
          provider: 'codex',
          sessionId: sessionId || capturedSessionId || null,
          sessionName: sessionSummary,
          stopReason: 'completed'
        });
      }
    }

  } catch (error) {
    const session = activeCodexSessions.get(sessionKey() || '');
    const runError = error instanceof Error ? error : new Error(String(error));
    const wasAborted =
      session?.status === 'aborted' ||
      runError.name === 'AbortError' ||
      runError.message.toLowerCase().includes('aborted');

    if (!wasAborted) {
      console.error('[Codex] Error:', error);

      if (!errorSurfaced) {
        // Check if Codex SDK is available for a clearer error message
        const installed = await context.isProviderInstalled();
        const errorContent = !installed
          ? 'Codex CLI is not configured. Please set up authentication first.'
          : runError.message;

        sendMessage(ws, createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
      }
      sendMessage(ws, createCompleteMessage({
        provider: 'codex',
        sessionId: capturedSessionId || sessionId || null,
        exitCode: 1,
      }));
      if (!terminalFailure) {
        notifyRunFailed({
          userId: ws?.userId || null,
          provider: 'codex',
          sessionId: sessionId || capturedSessionId || null,
          sessionName: sessionSummary,
          error
        });
      }
    }

  } finally {
    // Update session status
    if (sessionKey()) {
      const session = activeCodexSessions.get(sessionKey() || '');
      if (session) {
        session.status = session.status === 'aborted' ? 'aborted' : 'completed';
      }
    }
  }
}

/**
 * `codex exec`, which the SDK drives, has no slash commands — a `/compact`
 * prompt reached the model as ordinary text, so the context grew instead of
 * shrinking. Every caller that sends `/compact` (the chat's compact action,
 * rooms' compaction) means the CLI's command, so it is run here through the
 * app-server's real compaction instead of as a turn.
 */
const COMPACT_COMMAND = '/compact';

async function compactCodexThread(
  providerSessionId: string | null | undefined,
  sessionId: string | null | undefined,
  workingDirectory: string,
  ws: ProviderRuntimeWriter,
) {
  const replySessionId = providerSessionId || sessionId || null;
  try {
    if (!providerSessionId) {
      throw new Error('There is no conversation to compact yet.');
    }
    await codexAppServer.compactThread({ threadId: providerSessionId, cwd: workingDirectory });
    sendMessage(ws, createNormalizedMessage({ kind: 'text', role: 'assistant', content: 'Context compacted', sessionId: replySessionId, provider: 'codex' }));
    sendMessage(ws, createCompleteMessage({ provider: 'codex', sessionId: replySessionId, actualSessionId: providerSessionId, exitCode: 0 }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[Codex] Compaction failed:', message);
    sendMessage(ws, createNormalizedMessage({ kind: 'error', content: message, sessionId: replySessionId, provider: 'codex' }));
    sendMessage(ws, createCompleteMessage({ provider: 'codex', sessionId: replySessionId, exitCode: 1 }));
  }
}

/**
 * Abort an active Codex session
 * @param {string} sessionId - Session ID to abort
 * @returns {boolean} - Whether abort was successful
 */
function abortCodexSession(sessionId: string) {
  const session = activeCodexSessions.get(sessionId);

  if (!session) {
    return false;
  }

  session.status = 'aborted';
  try {
    session.abortController?.abort();
  } catch (error) {
    console.warn(`[Codex] Failed to abort session ${sessionId}:`, error);
  }

  return true;
}

/** Used by the providers module's CodexProvider to run and abort SDK turns. */
export const codexRuntime = {
  run: queryCodex,
  abort: abortCodexSession,
};

/**
 * Helper to send message via WebSocket or writer
 * @param {WebSocket|object} ws - WebSocket or response writer
 * @param {object} data - Data to send
 */
function sendMessage(ws: ProviderRuntimeWriter, data: unknown) {
  try {
    if (ws.isSSEStreamWriter || ws.isWebSocketWriter) {
      // Writer handles stringification (SSEStreamWriter or WebSocketWriter)
      ws.send(data);
    } else if (typeof ws.send === 'function') {
      // Raw WebSocket - stringify here
      ws.send(JSON.stringify(data));
    }
  } catch (error) {
    console.error('[Codex] Error sending message:', error);
  }
}

// Clean up old completed sessions periodically
const completedSessionCleanupTimer = setInterval(() => {
  const now = Date.now();
  const maxAge = 30 * 60 * 1000; // 30 minutes

  for (const [id, session] of activeCodexSessions.entries()) {
    if (session.status !== 'running') {
      const startedAt = new Date(session.startedAt).getTime();
      if (now - startedAt > maxAge) {
        activeCodexSessions.delete(id);
      }
    }
  }
}, 5 * 60 * 1000); // Every 5 minutes

// Runtime cleanup should not keep focused tests or one-off scripts alive after
// their provider work has completed.
completedSessionCleanupTimer.unref?.();
