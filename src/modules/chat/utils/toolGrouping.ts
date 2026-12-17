import type { ChatMessage, ToolGroupCount, ToolGroupItem } from '@/shared/types';
import { getToolConfig } from '@/modules/chat/tools/configs/toolConfigs';

export const TOOL_GROUP_THRESHOLD = 2;

/** How many of a group's tool inputs the collapsed summary line spells out. */
const PREVIEWED_TOOL_COUNT = 2;


export type MessageListItem = ChatMessage | ToolGroupItem;

export function isToolGroupItem(item: MessageListItem): item is ToolGroupItem {
  return '_isGroup' in item && (item as ToolGroupItem)._isGroup === true;
}

// 사용자가 읽거나 답해야 하는 카드. 다른 도구와 함께 접으면 놓친다.
const NEVER_GROUPED_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'exit_plan_mode']);

// 펼친 채로 진행 상황을 보여 주는 체크리스트. 자기들끼리만 묶는다.
const CHECKLIST_TOOL = 'TodoWrite';

const TOOL_KINDS: Record<string, string> = {
  Bash: 'command',
  PowerShell: 'command',
  exec: 'command',
  Read: 'read',
  Edit: 'edit',
  Write: 'edit',
  ApplyPatch: 'edit',
  NotebookEdit: 'edit',
  Grep: 'search',
  Glob: 'search',
  WebSearch: 'web',
  WebFetch: 'web',
  TodoWrite: 'checklist',
};

function hasFailed(message: ChatMessage): boolean {
  return Boolean(message.toolResult?.isError) || message.toolStatus === 'failed';
}

function isStillRunning(message: ChatMessage): boolean {
  return !message.toolResult || message.toolStatus === 'in_progress';
}

function isGroupableToolMessage(message: ChatMessage): message is ChatMessage & { toolName: string } {
  return Boolean(
    message.isToolUse
    && message.toolName
    && !message.isSubagentContainer
    && !NEVER_GROUPED_TOOLS.has(message.toolName)
    // 실패는 접힌 줄 안에 숨지 않고 제자리에 보인다.
    && !hasFailed(message),
  );
}

function canShareGroup(first: ChatMessage, candidate: ChatMessage): boolean {
  return first.toolName === candidate.toolName
    || (first.toolName !== CHECKLIST_TOOL && candidate.toolName !== CHECKLIST_TOOL);
}

/** 묶음 안의 도구와 생각을 종류별로 센다. 처음 쓴 순서를 지키고, MCP 는 서버 이름으로 묶는다. */
function countToolKinds(messages: ChatMessage[]): ToolGroupCount[] {
  const counts = new Map<string, ToolGroupCount>();
  for (const message of messages) {
    if (message.isThinking) {
      continue;
    }
    const toolName = message.toolName || '';
    const mcpServer = /^mcp__(.+?)__/.exec(toolName)?.[1];
    const kind = TOOL_KINDS[toolName] ?? 'other';
    const name = kind === 'other' ? mcpServer ?? toolName : undefined;
    const key = `${kind}:${name ?? ''}`;
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { kind, name, count: 1 });
    }
  }
  const thinkingCount = messages.filter((message) => message.isThinking).length;
  // 생각은 곁들인 것이라 맨 뒤에 적는다.
  return [...counts.values(), ...(thinkingCount > 0 ? [{ kind: 'thinking', count: thinkingCount }] : [])];
}

// Messages that render nothing (e.g. reasoning hidden when showThinking is off)
// shouldn't split an otherwise-continuous run of tools — providers like
// Codex interleave hidden reasoning between consecutive tool calls.
function rendersNothing(message: ChatMessage, showThinking: boolean): boolean {
  return Boolean(message.isThinking && !showThinking);
}

function isVisibleThinking(message: ChatMessage, showThinking: boolean): boolean {
  return Boolean(message.isThinking && showThinking);
}

function parseToolInput(toolInput: unknown): unknown {
  if (typeof toolInput !== 'string') {
    return toolInput;
  }

  try {
    return JSON.parse(toolInput);
  } catch {
    return toolInput;
  }
}

function getToolInputPreview(message: ChatMessage): string {
  const config = getToolConfig(message.toolName || 'UnknownTool').input;
  const parsedInput = parseToolInput(message.toolInput);
  // 명령은 AI 가 적은 설명이 있으면 그쪽이 읽기 쉽다.
  if (message.toolName === 'Bash' || message.toolName === 'PowerShell') {
    const description = (parsedInput as { description?: unknown } | null)?.description;
    if (typeof description === 'string' && description.trim()) {
      return description.trim();
    }
  }
  const title = typeof config.title === 'function' ? config.title(parsedInput) : config.title;
  const value = config.getValue?.(parsedInput);

  return String(value || title || message.displayText || message.content || '').trim();
}

/**
 * Builds the collapsed group's summary line.
 *
 * Computed here rather than in the component so it happens once per grouping
 * pass instead of once per group render. It is not cached beyond that: grouping
 * re-runs on every 100ms stream tick because visibleMessages is a fresh array,
 * and a run's preview changes as the run grows, so a cache would have to be
 * keyed on the whole run. Measured at 0.18ms per tick over a 100-message window,
 * which is a seventh of what the store's own per-tick merge costs — not worth
 * the staleness risk.
 */
function buildGroupPreview(messages: ChatMessage[]): string {
  const named = messages
    .slice(0, PREVIEWED_TOOL_COUNT)
    .map(getToolInputPreview)
    .filter(Boolean);

  const previewText = named.join(', ');
  // Subtracted from the previews actually printed, not from the two slots the
  // line reserves, so that named + extraCount === messages.length for every
  // input. A tool whose input yields no text — a Read with no file_path, an
  // input still arriving as partial JSON — is genuinely not named, so it
  // belongs in the remainder. Counting slots instead makes a group of three
  // whose first preview is empty render "/b.ts, +1 more" beside an x3 badge.
  const extraCount = messages.length - named.length;

  if (!previewText) {
    return extraCount > 0 ? `+${extraCount} more` : '';
  }

  return extraCount > 0 ? `${previewText}, +${extraCount} more` : previewText;
}

export function groupConsecutiveTools(
  messages: ChatMessage[],
  showThinking: boolean = true,
): MessageListItem[] {
  const items: MessageListItem[] = [];
  let index = 0;

  while (index < messages.length) {
    const message = messages[index];

    // 도구 사이에 낀 생각도 한 줄에 접는다. 따로 두면 `도구 → 생각` 을 되풀이할 때마다
    // 새 줄이 생긴다.
    // 답변을 여는 생각은 AI 이름과 시각을 달고 있어 밖에 둔다. 접으면 그 줄까지 숨는다.
    const opensTurn = messages[index - 1]?.type !== message.type;
    if (!isGroupableToolMessage(message) && (opensTurn || !isVisibleThinking(message, showThinking))) {
      items.push(message);
      index += 1;
      continue;
    }

    const run: ChatMessage[] = [];
    let firstTool: ChatMessage | null = null;
    let nextIndex = index;

    while (nextIndex < messages.length) {
      const candidate = messages[nextIndex];

      // Skip invisible interleaved messages so they don't break the run.
      if (rendersNothing(candidate, showThinking)) {
        nextIndex += 1;
        continue;
      }

      if (isVisibleThinking(candidate, showThinking)) {
        run.push(candidate);
        nextIndex += 1;
        continue;
      }

      if (isGroupableToolMessage(candidate) && (!firstTool || canShareGroup(firstTool, candidate))) {
        firstTool ??= candidate;
        run.push(candidate);
        nextIndex += 1;
        continue;
      }

      break;
    }

    // 대화 끝에서 아직 도는 도구는 묶음 밖에 둔다. 지금 무엇을 하는지 펼치지 않고도 보인다.
    // 뒤에 다른 말이 이어졌다면 결과가 없어도 이미 끝난 일이다.
    const firstRunning = nextIndex >= messages.length
      ? run.findIndex((item) => !item.isThinking && isStillRunning(item))
      : -1;
    const finished = firstRunning === -1 ? run : run.slice(0, firstRunning);
    const finishedTools = finished.filter((item) => !item.isThinking);

    // 도구가 하나뿐이면 생각이 붙어 있어도 접지 않는다. 그 도구가 그대로 보이는 편이 낫다.
    if (finishedTools.length >= TOOL_GROUP_THRESHOLD) {
      items.push({
        _isGroup: true,
        toolName: finishedTools[0].toolName || '',
        messages: finished,
        timestamp: finished[0].timestamp,
        preview: buildGroupPreview(finishedTools),
        counts: countToolKinds(finished),
      });
    } else {
      items.push(...finished);
    }
    items.push(...run.slice(finished.length));

    index = nextIndex;
  }

  return items;
}
