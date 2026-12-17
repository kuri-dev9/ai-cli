import React, { memo, useMemo, useCallback } from 'react';

import type { DiffLine, Project,ToolStatus } from '@/shared/types';
import { formatToolDisplayName, getToolConfig } from '@/modules/chat/tools/configs/toolConfigs';
import { OneLineDisplay } from '@/modules/chat/tools/OneLineDisplay';
import { BashCommandDisplay } from '@/modules/chat/tools/BashCommandDisplay';
import { CollapsibleDisplay } from '@/modules/chat/tools/CollapsibleDisplay';
import { ToolDiffViewer } from '@/modules/chat/tools/ToolDiffViewer';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';
import { FileListContent } from '@/modules/chat/tools/ContentRenderers/FileListContent';
import { TodoListContent } from '@/modules/chat/tools/ContentRenderers/TodoListContent';
import { TaskListContent } from '@/modules/chat/tools/ContentRenderers/TaskListContent';
import { TextContent } from '@/modules/chat/tools/ContentRenderers/TextContent';
import { QuestionAnswerContent } from '@/modules/chat/tools/ContentRenderers/QuestionAnswerContent';
import { PlanDisplay } from '@/modules/chat/tools/PlanDisplay';
import { ToolStatusBadge } from '@/modules/chat/tools/ToolStatusBadge';
import { DiffStatsBadge } from '@/modules/chat/tools/DiffStatsBadge';
import { ViewDocumentButton } from '@/modules/chat/tools/ViewDocumentButton';
import { parseToolPayload, summarizeDiff } from '@/modules/chat/utils/messageTransforms';

type ToolRendererProps = {
  toolName: string;
  toolInput: any;
  toolResult?: any;
  toolId?: string;
  mode: 'input' | 'result';
  onFileOpen?: (filePath: string, diffInfo?: any) => void;
  createDiff?: (oldStr: string, newStr: string) => DiffLine[];
  selectedProject?: Project | null;
  showRawParameters?: boolean;
  rawToolInput?: string;
  /** Lifecycle the provider reported, when it reports one. Overrides the result-based inference. */
  toolStatus?: string;
  /** The rendered result of this call, shown when the input row is expanded so a call stays one line. */
  resultContent?: React.ReactNode;
  /** Set on a result that sits inside its input row: opening that row should show it without a second click. */
  embedded?: boolean;
};

function getToolCategory(toolName: string): string {
  if (['Edit', 'Write', 'ApplyPatch'].includes(toolName)) return 'edit';
  if (['Grep', 'Glob'].includes(toolName)) return 'search';
  if (toolName === 'Bash') return 'bash';
  if (['TodoWrite', 'TodoRead'].includes(toolName)) return 'todo';
  if (['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'].includes(toolName)) return 'task';
  if (toolName === 'Task') return 'agent';
  if (toolName === 'exit_plan_mode' || toolName === 'ExitPlanMode') return 'plan';
  if (toolName === 'AskUserQuestion') return 'question';
  return 'default';
}

// Exact denial messages from the Claude runtime adapter — other providers can't reliably signal denial
const CLAUDE_DENIAL_MESSAGES = [
  'user denied tool use',
  'tool disallowed by settings',
  'permission request timed out',
  'permission request cancelled',
];

function deriveToolStatus(toolResult: any, reportedStatus?: string): ToolStatus {
  // Codex reports a command's lifecycle directly, so a row can show as running
  // while its output is still streaming in rather than only once it finishes.
  if (reportedStatus === 'in_progress') return 'running';
  if (reportedStatus === 'failed') return 'error';
  if (!toolResult) return 'running';
  if (toolResult.isError) {
    const content = String(toolResult.content || '').toLowerCase().trim();
    if (CLAUDE_DENIAL_MESSAGES.some((msg) => content.includes(msg))) {
      return 'denied';
    }
    return 'error';
  }
  return 'completed';
}

/**
 * Main tool renderer router
 * Routes to OneLineDisplay or CollapsibleDisplay based on tool config
 *
 * Rendered by chat's MessageComponent for every tool call and tool result in
 * the transcript; it is the single entry point for tool presentation.
 */
export const ToolRenderer: React.FC<ToolRendererProps> = memo(({
  toolName,
  toolInput,
  toolResult,
  toolId,
  mode,
  onFileOpen,
  createDiff,
  selectedProject,
  showRawParameters = false,
  rawToolInput,
  toolStatus: reportedStatus,
  resultContent,
  embedded = false,
}) => {
  const config = getToolConfig(toolName);
  const displayConfig: any = mode === 'input' ? config.input : config.result;
  // Namespaced MCP ids are unreadable as-is; every renderer gets the friendly
  // form while lookups keep using the provider's real tool name.
  const displayName = formatToolDisplayName(toolName);

  const parsedData = useMemo(
    () => parseToolPayload(mode === 'input' ? toolInput : toolResult),
    [mode, toolInput, toolResult],
  );

  // Only derive and show status badge on input renders
  const toolStatus = useMemo(
    () => mode === 'input' ? deriveToolStatus(toolResult, reportedStatus) : undefined,
    [mode, toolResult, reportedStatus],
  );

  const handleAction = useCallback(() => {
    if (displayConfig?.action === 'open-file' && onFileOpen) {
      const value = displayConfig.getValue?.(parsedData) || '';
      onFileOpen(value);
    }
  }, [displayConfig, parsedData, onFileOpen]);

  if (!displayConfig) return null;

  // Bash renders as a Codex-style command row: the command on a single line with
  // a chevron that expands to show the output inline. The combined view lives on
  // the input render; the separate result section is suppressed in MessageComponent.
  if (toolName === 'Bash' && mode === 'input') {
    const command = typeof parsedData === 'object' && parsedData !== null && 'command' in parsedData
      ? String(parsedData.command || '')
      : typeof toolInput === 'string'
        ? toolInput
        : typeof rawToolInput === 'string'
          ? rawToolInput
          : '';
    const description = typeof parsedData === 'object' && parsedData !== null && 'description' in parsedData
      ? String(parsedData.description || '')
      : undefined;
    const output = typeof toolResult?.content === 'string'
      ? toolResult.content
      : toolResult?.content != null
        ? String(toolResult.content)
        : '';
    return (
      <BashCommandDisplay
        command={command}
        description={description}
        output={output}
        isError={Boolean(toolResult?.isError)}
        status={toolStatus !== 'completed' ? toolStatus : undefined}
        // Commands stay collapsed by default — including failures; the status
        // badge marks errors and the output expands via the chevron.
        defaultOpen={false}
      />
    );
  }

  if (displayConfig.type === 'one-line') {
    const value = displayConfig.getValue?.(parsedData) || '';
    const secondary = displayConfig.getSecondary?.(parsedData);

    return (
      <OneLineDisplay
        toolName={displayName}
        icon={displayConfig.icon}
        label={displayConfig.label}
        value={value}
        secondary={secondary}
        action={displayConfig.action}
        onAction={handleAction}
        style={displayConfig.style}
        wrapText={displayConfig.wrapText}
        colorScheme={displayConfig.colorScheme}
        status={toolStatus !== 'completed' ? toolStatus : undefined}
        details={resultContent}
        detailsDefaultOpen={config.result?.defaultOpen}
      />
    );
  }

  if (displayConfig.type === 'plan') {
    const title = typeof displayConfig.title === 'function'
      ? displayConfig.title(parsedData)
      : displayConfig.title || 'Plan';

    const contentProps = displayConfig.getContentProps?.(parsedData, {
      selectedProject,
      createDiff,
      onFileOpen
    }) || {};

    const isStreaming = mode === 'input' && !toolResult;

    return (
      <PlanDisplay
        title={title}
        content={contentProps.content || ''}
        defaultOpen={displayConfig.defaultOpen ?? false}
        isStreaming={isStreaming}
        showRawParameters={mode === 'input' && showRawParameters}
        rawContent={rawToolInput}
        toolName={toolName}
        toolId={toolId}
      />
    );
  }

  if (displayConfig.type === 'collapsible') {
    const title = typeof displayConfig.title === 'function'
      ? displayConfig.title(parsedData)
      : displayConfig.title || 'Details';

    const defaultOpen = embedded || Boolean(displayConfig.defaultOpen);

    const contentProps = displayConfig.getContentProps?.(parsedData, {
      selectedProject,
      createDiff,
      onFileOpen
    }) || {};

    let contentComponent: React.ReactNode = null;

    switch (displayConfig.contentType) {
      case 'diff':
        if (createDiff) {
          contentComponent = (
            <ToolDiffViewer
              {...contentProps}
              createDiff={createDiff}
              onFileClick={() => onFileOpen?.(contentProps.filePath)}
            />
          );
        }
        break;

      case 'markdown':
        contentComponent = <MarkdownContent content={contentProps.content || ''} />;
        break;

      case 'file-list':
        contentComponent = (
          <FileListContent
            files={contentProps.files || []}
            onFileClick={onFileOpen}
            title={contentProps.title}
          />
        );
        break;

      case 'todo-list':
        if (contentProps.todos?.length > 0) {
          contentComponent = (
            <TodoListContent
              todos={contentProps.todos}
              isResult={contentProps.isResult}
            />
          );
        }
        break;

      case 'task':
        contentComponent = <TaskListContent content={contentProps.content || ''} />;
        break;

      case 'question-answer':
        contentComponent = (
          <QuestionAnswerContent
            questions={contentProps.questions || []}
            answers={contentProps.answers || {}}
            // 결과가 이미 왔으면(답했거나 시간이 지나 닫혔으면) 기다리는 중이 아니다.
            hasResult={Boolean(toolResult)}
          />
        );
        break;

      case 'text':
        contentComponent = (
          <TextContent
            content={contentProps.content || ''}
            format={contentProps.format || 'plain'}
          />
        );
        break;

      case 'success-message': {
        const msg = displayConfig.getMessage?.(parsedData) || 'Success';
        contentComponent = (
          <div className="flex items-center gap-1.5 text-xs text-green-600 dark:text-green-400">
            <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            {msg}
          </div>
        );
        break;
      }
    }

    const handleTitleClick = (toolName === 'Edit' || toolName === 'Write' || toolName === 'ApplyPatch') && contentProps.filePath && onFileOpen
      ? () => onFileOpen(contentProps.filePath, {
          old_string: contentProps.oldContent,
          new_string: contentProps.newContent
        })
      : undefined;

    // Not memoized on purpose: `createDiff` is the session's cached calculator,
    // so this is a Map hit on the same key ToolDiffViewer is about to use.
    const diffStats = displayConfig.contentType === 'diff'
      && createDiff
      && typeof contentProps.oldContent === 'string'
      && typeof contentProps.newContent === 'string'
      ? summarizeDiff(createDiff(contentProps.oldContent, contentProps.newContent))
      : null;

    // 파일을 쓰거나 고친 카드에는 지금 디스크의 내용을 대화 옆에 띄우는 "보기"
    // 단추를 붙인다. 제목을 누르면 그 한 번의 diff 가, 보기를 누르면 이후 수정까지
    // 따라가는 최신본이 열린다. 실패·거부된 쓰기는 볼 것이 없으므로 뺀다.
    const documentPath = (toolName === 'Edit' || toolName === 'Write' || toolName === 'ApplyPatch')
      && typeof contentProps.filePath === 'string'
      && contentProps.filePath.length > 0
      && toolStatus !== 'error'
      && toolStatus !== 'denied'
      ? contentProps.filePath
      : null;

    const statusBadge = toolStatus && toolStatus !== 'completed'
      ? <ToolStatusBadge status={toolStatus} />
      : null;
    const statsBadge = diffStats ? <DiffStatsBadge stats={diffStats} /> : null;
    // The header is sticky while the section is open, so the counts stay
    // visible over a long diff rather than scrolling away with it.
    const badgeElement = statusBadge || statsBadge
      ? (
        <span className="inline-flex items-center gap-1.5">
          {statsBadge}
          {statusBadge}
        </span>
      )
      : undefined;

    return (
      <CollapsibleDisplay
        toolName={displayName}
        toolId={toolId}
        title={title}
        defaultOpen={defaultOpen}
        onTitleClick={handleTitleClick}
        badge={badgeElement}
        action={documentPath ? <ViewDocumentButton filePath={documentPath} /> : undefined}
        showRawParameters={mode === 'input' && showRawParameters}
        rawContent={rawToolInput}
        toolCategory={getToolCategory(toolName)}
      >
        {contentComponent}
        {resultContent}
      </CollapsibleDisplay>
    );
  }

  return null;
});

ToolRenderer.displayName = 'ToolRenderer';
