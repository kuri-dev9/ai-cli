import { useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { LLMProvider, Project, ProjectSession, SessionWithProvider } from '@/shared/types';
import { useRoomIndex } from '@/shared/hooks/useRoomIndex';
import { closedSessionLockKey, useProjectLocks } from '@/shared/projectLocks';
import SidebarLockedRow from '@/modules/sidebar/SidebarLockedRow';
import SidebarSessionItem from '@/modules/sidebar/SidebarSessionItem';
import SidebarRoomGroup from '@/modules/sidebar/SidebarRoomGroup';
import { groupRoomSessions, sessionIdsOfRow } from '@/modules/sidebar/utils/roomGroups';
import { getSessionName } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import type { SidebarRoomGroup as RoomGroup } from '@/modules/sidebar/utils/roomGroups';
import { buildProjectSessionTree } from '@/modules/sidebar/utils/projectSessionTree';
import { useSessionPins } from '@/modules/sidebar/hooks/useSessionPins';

type SidebarProjectSessionsProps = {
  project: Project;
  isExpanded: boolean;
  sessions: SessionWithProvider[];
  selectedSession: ProjectSession | null;
  initialSessionsLoaded: boolean;
  hasMoreSessions: boolean;
  isLoadingMoreSessions: boolean;
  activeSessions: ReadonlySet<string>;
  attentionSessionIds: ReadonlySet<string>;
  currentTime: Date;
  /** The session being renamed, when it belongs to this project. */
  sessionRenameId: string | null;
  sessionRenameDraft: string;
  onRenameDraftChange: (draft: string) => void;
  onStartEditingSession: (projectId: string, sessionId: string, initialName: string) => void;
  onCancelEditingSession: () => void;
  onSaveEditingSession: (projectName: string, sessionId: string, summary: string, provider: LLMProvider) => void;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: SessionWithProvider, projectName: string) => void;
  onDeleteSession: (sessionId: string, sessionTitle: string) => void;
  onForkSession?: (session: SessionWithProvider) => void;
  onMoveSession?: (session: SessionWithProvider) => void;
  onLoadMoreSessions: (projectId: string) => void;
  t: TFunction;
};

/** 접혀 있을 때 위에서부터 늘 보여 주는 최근 가족(뿌리 대화와 그 포크) 개수. */
const RECENT_SESSION_LIMIT = 5;

/** 포크 한 단계마다 들이는 폭(px). */
const FORK_INDENT_PX = 12;
/** 이보다 깊은 포크는 더 들이지 않는다. 좁은 사이드바에서 제목이 사라지지 않게 한다. */
const MAX_FORK_INDENT_DEPTH = 4;

type TreeRow = ReturnType<typeof buildProjectSessionTree>[number];

/**
 * 접힌 상태에서 그릴 가족만 고른다.
 *
 * 가족(뿌리 대화와 그 아래 포크)을 한 덩어리로 세어 최근 N개를 남긴다. 그에 더해
 * 고정했거나, 열려 있거나, 돌고 있거나, 확인을 기다리는 대화가 든 가족은 오래됐어도
 * 개수 제한 없이 남긴다. 그렇지 않으면 프로젝트에 알림 점이 떠 있는데 목록을 펼쳐도
 * 해당 세션이 안 보이는 상황이 생긴다. 룸 행은 그 안에 접힌 참가자 세션의 상태까지
 * 함께 본다. 순서는 트리 순서를 따른다.
 */
const selectCollapsedRows = (
  rows: TreeRow[],
  roomsByHostId: Map<string, RoomGroup>,
  keepIds: (id: string) => boolean,
): TreeRow[] => {
  const keptRoots = new Set<string>();
  const seenRoots: string[] = [];
  for (const row of rows) {
    if (row.depth === 0) seenRoots.push(row.rootId);
    if (seenRoots.length <= RECENT_SESSION_LIMIT && row.depth === 0) keptRoots.add(row.rootId);
    if (sessionIdsOfRow(row.session.id, roomsByHostId).some(keepIds)) keptRoots.add(row.rootId);
  }
  return rows.filter((row) => keptRoots.has(row.rootId));
};

/**
 * 접어 둔 포크 아래를 빼고, 남은 줄마다 이어 그릴 형제 세로줄의 깊이를 붙인다.
 * 보이는 열만 들고 다니므로 깊은 사슬도 길이에 비례해 끝난다.
 */
const applyForkCollapse = (rows: TreeRow[], collapsedForks: ReadonlySet<string>) => {
  let hiddenBelowDepth = Infinity;
  const visible: Array<TreeRow & { continuationDepths: number[] }> = [];
  const continuingAncestors = new Set<number>();
  for (const row of rows) {
    if (row.depth > hiddenBelowDepth) continue;
    hiddenBelowDepth = row.hasChildren && collapsedForks.has(row.session.id) ? row.depth : Infinity;
    for (const depth of continuingAncestors) {
      if (depth >= row.depth) continuingAncestors.delete(depth);
    }
    visible.push({ ...row, continuationDepths: [...continuingAncestors] });
    if (row.depth > 0 && row.depth < MAX_FORK_INDENT_DEPTH && !row.isLastSibling) {
      continuingAncestors.add(row.depth);
    }
  }
  return visible;
};

function SessionListSkeleton() {
  return (
    <>
      {Array.from({ length: 3 }).map((_, index) => (
        <div key={index} className="rounded-md p-2">
          <div className="flex items-start gap-2">
            <div className="mt-0.5 h-3 w-3 animate-pulse rounded-full bg-muted" />
            <div className="flex-1 space-y-1">
              <div className="h-3 animate-pulse rounded bg-muted" style={{ width: `${60 + index * 15}%` }} />
              <div className="h-2 w-1/2 animate-pulse rounded bg-muted" />
            </div>
          </div>
        </div>
      ))}
    </>
  );
}

/** Rendered by SidebarProjectItem to show an expanded project's sessions as a fork tree (pinned families first), delegating each row to SidebarSessionItem. */
export default function SidebarProjectSessions({
  project,
  isExpanded,
  sessions,
  selectedSession,
  initialSessionsLoaded,
  hasMoreSessions,
  isLoadingMoreSessions,
  activeSessions,
  attentionSessionIds,
  currentTime,
  sessionRenameId,
  sessionRenameDraft,
  onRenameDraftChange,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  onProjectSelect,
  onSessionSelect,
  onDeleteSession,
  onForkSession,
  onMoveSession,
  onLoadMoreSessions,
  t,
}: SidebarProjectSessionsProps) {
  // 오래된 세션까지 펼쳐 보고 있는지. 프로젝트를 접었다 펼쳐도 유지되도록
  // 프로젝트 행마다 따로 들고 있다.
  const [showOlderSessions, setShowOlderSessions] = useState(false);
  // 사용자가 접어 둔 포크 부모. 이 화면에만 두고 저장하지 않는다.
  const [collapsedForks, setCollapsedForks] = useState<ReadonlySet<string>>(() => new Set());
  // 마지막으로 조상을 펼쳐 준 대상(열린 대화·이름 바꾸는 대화). 대상이 바뀔 때만 다시
  // 펼친다 — 그 뒤에 사용자가 접은 것은 존중한다.
  const [revealedTargetKey, setRevealedTargetKey] = useState('');
  const rooms = useRoomIndex();
  const pins = useSessionPins();
  // 잠금이 바뀌면 다시 그린다. 값은 closedSessionLockKey 가 읽는다.
  useProjectLocks();

  if (!isExpanded) {
    return null;
  }

  // 고정한 대화가 아직 받지 않은 페이지에 있으면 고정 목록의 요약으로 끼워 넣는다.
  // 페이지 개수(offset)에는 세지 않는다. 받을 페이지가 없는데 빠져 있다면 일부러 걸러진
  // 것(꺼 둔 CLI, "실행 중" 탭)이라 넣지 않는다.
  const projectPins = pins?.sessions.filter((pin) => pin.projectId === project.projectId) ?? [];
  const loadedIds = new Set(sessions.map((session) => session.id));
  const offPagePins: SessionWithProvider[] = hasMoreSessions
    ? projectPins.filter((pin) => !loadedIds.has(pin.sessionId)).map((pin) => ({
      id: pin.sessionId,
      summary: pin.sessionTitle,
      __provider: pin.provider,
      __projectId: project.projectId,
      localModel: pin.localModel,
      lastActivity: pin.lastActivity ?? undefined,
      forkedFromSessionId: pin.forkedFromSessionId,
      forkAncestors: pin.forkAncestors,
    }))
    : [];

  // 순서: 잠금으로 거르기 → 룸 참가자 접기 → 포크 트리.
  // 방장 대화가 잠긴 룸의 참가자는 따로 풀 수 없으니 방장 행 하나만 남긴다.
  const reachableSessions = [...sessions, ...offPagePins].filter((session) => {
    const lockKey = closedSessionLockKey(session);
    return !lockKey || lockKey === `session:${session.id}`;
  });
  // 룸 참가자 세션은 목록에서 빼서 호스트 행 아래에 묶는다.
  const { sessions: rowSessions, roomsByHostId } = groupRoomSessions(reachableSessions, rooms);
  const foldedIds = new Set([...roomsByHostId.values()].flatMap((group) => group.members.map((member) => member.participant.sessionId)));
  const treeRows = buildProjectSessionTree(rowSessions, project.projectId, projectPins.map((pin) => pin.sessionId), foldedIds);
  const hasSessions = treeRows.length > 0;
  const hasForks = treeRows.some((row) => row.hasChildren);

  // 열린 대화나 이름을 바꾸는 대화가 접힌 포크 아래에 있으면 그 조상을 펼친다.
  const revealTargets = [selectedSession?.id, sessionRenameId].filter((id): id is string => Boolean(id));
  const revealTargetKey = revealTargets.join('\n');
  if (revealTargetKey !== revealedTargetKey) {
    const parentById = new Map(treeRows.map((row) => [row.session.id, row.parentId]));
    const ancestors = new Set<string>();
    for (const target of revealTargets) {
      let parentId = parentById.get(target) ?? null;
      while (parentId && !ancestors.has(parentId)) {
        ancestors.add(parentId);
        parentId = parentById.get(parentId) ?? null;
      }
    }
    setRevealedTargetKey(revealTargetKey);
    if ([...ancestors].some((id) => collapsedForks.has(id))) {
      setCollapsedForks(new Set([...collapsedForks].filter((id) => !ancestors.has(id))));
    }
  }

  const pinnedIds = pins?.pinnedIds;
  const keepIds = (id: string) => (
    id === selectedSession?.id
    || activeSessions.has(id)
    || attentionSessionIds.has(id)
    || Boolean(pinnedIds?.has(id))
  );
  const familyRows = showOlderSessions ? treeRows : selectCollapsedRows(treeRows, roomsByHostId, keepIds);
  const visibleRows = applyForkCollapse(familyRows, collapsedForks);
  const hiddenSessionCount = treeRows.length - familyRows.length;
  const rootCount = treeRows.filter((row) => row.depth === 0).length;
  const canCollapse = showOlderSessions && rootCount > RECENT_SESSION_LIMIT;

  const toggleForks = (sessionId: string) => {
    setCollapsedForks((previous) => {
      const next = new Set(previous);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };

  // 서버에서 더 받아 온 세션이 접힌 쪽으로 사라지면 눌러도 아무 일 없어 보이므로 함께 펼친다.
  const loadMoreSessions = () => {
    setShowOlderSessions(true);
    onLoadMoreSessions(project.projectId);
  };

  const renderSessionRow = (session: SessionWithProvider) => {
    const lockKey = closedSessionLockKey(session);
    if (lockKey) {
      return <SidebarLockedRow name={getSessionName(session, t)} lockKey={lockKey} t={t} />;
    }
    const roomGroup = roomsByHostId.get(session.id);
    return roomGroup ? (
      <SidebarRoomGroup
        group={roomGroup}
        project={project}
        session={session}
        selectedSession={selectedSession}
        activeSessions={activeSessions}
        attentionSessionIds={attentionSessionIds}
        currentTime={currentTime}
        sessionRenameId={sessionRenameId}
        sessionRenameDraft={sessionRenameDraft}
        onRenameDraftChange={onRenameDraftChange}
        onStartEditingSession={onStartEditingSession}
        onCancelEditingSession={onCancelEditingSession}
        onSaveEditingSession={onSaveEditingSession}
        onProjectSelect={onProjectSelect}
        onSessionSelect={onSessionSelect}
        onDeleteSession={onDeleteSession}
        onForkSession={onForkSession}
        onMoveSession={onMoveSession}
        t={t}
      />
    ) : (
      <SidebarSessionItem
        project={project}
        session={session}
        selectedSession={selectedSession}
        isProcessing={activeSessions.has(session.id)}
        needsAttention={attentionSessionIds.has(session.id)}
        currentTime={currentTime}
        onRenameDraftChange={onRenameDraftChange}
        isEditing={session.id === sessionRenameId}
        renameDraft={session.id === sessionRenameId ? sessionRenameDraft : ''}
        onStartEditingSession={onStartEditingSession}
        onCancelEditingSession={onCancelEditingSession}
        onSaveEditingSession={onSaveEditingSession}
        onProjectSelect={onProjectSelect}
        onSessionSelect={onSessionSelect}
        onDeleteSession={onDeleteSession}
        onForkSession={onForkSession}
        onMoveSession={onMoveSession}
        t={t}
      />
    );
  };

  return (
    <div className="ml-3 space-y-1 border-l border-border pl-3">
      {!initialSessionsLoaded ? (
        <SessionListSkeleton />
      ) : !hasSessions ? (
        <div className="px-3 py-2 text-left">
          <p className="text-xs text-muted-foreground">{t('sessions.noSessions')}</p>
        </div>
      ) : (
        <>
          {/* 포크가 있으면 줄 사이 간격을 줄 안쪽(pb-1)으로 옮겨 연결선이 끊기지 않게 한다. */}
          <div className={cn(!hasForks && 'space-y-1')} data-testid="project-session-tree">
            {visibleRows.map(({ session, parentId, depth, hasChildren, isLastSibling, continuationDepths }) => {
              const indentDepth = Math.min(depth, MAX_FORK_INDENT_DEPTH);
              const isCollapsed = collapsedForks.has(session.id);
              const sessionLabel = getSessionName(session, t);
              return (
                <div
                  key={session.id}
                  data-session-id={session.id}
                  data-parent-session-id={parentId ?? undefined}
                  data-fork-depth={depth}
                  className={cn('relative flex min-w-0 items-stretch', hasForks && 'pb-1')}
                  style={depth > 0 ? { paddingLeft: `${indentDepth * FORK_INDENT_PX}px` } : undefined}
                >
                  {/* 부모에서 내려와 이 줄로 꺾이는 연결선. 마지막 형제는 여기서 끝난다. */}
                  {parentId && (
                    <span
                      aria-hidden="true"
                      data-fork-connector={isLastSibling ? 'last' : 'branch'}
                      className="pointer-events-none absolute inset-y-0"
                      style={{ left: `${(indentDepth - 1) * FORK_INDENT_PX + FORK_INDENT_PX / 2}px`, width: `${FORK_INDENT_PX}px` }}
                    >
                      <span className={cn('absolute left-0 top-0 border-l border-muted-foreground/40', isLastSibling ? 'bottom-1/2' : 'bottom-0')} />
                      <span className="absolute left-0 top-1/2 border-t border-muted-foreground/40" style={{ width: hasChildren ? '6px' : '12px' }} />
                    </span>
                  )}
                  {/* 위쪽 형제가 아래로 이어질 때, 그 사이에 낀 자손 줄을 가로지르는 세로줄. */}
                  {continuationDepths.map((ancestorDepth) => (
                    <span
                      key={ancestorDepth}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 border-l border-muted-foreground/40"
                      style={{ left: `${(ancestorDepth - 1) * FORK_INDENT_PX + FORK_INDENT_PX / 2}px` }}
                    />
                  ))}
                  {/* 펼친 부모의 접기 단추 아래에서 첫 자식으로 내려가는 줄기. */}
                  {hasChildren && !isCollapsed && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-0 border-l border-muted-foreground/40"
                      style={{ left: `${Math.min(depth, MAX_FORK_INDENT_DEPTH - 1) * FORK_INDENT_PX + FORK_INDENT_PX / 2}px`, top: 'calc(50% + 7px)' }}
                    />
                  )}
                  {/* 포크가 하나라도 있는 프로젝트만 접기 단추 칸을 둔다. 줄이 가지런하도록 빈 칸도 둔다. */}
                  {hasForks && (hasChildren ? (
                    <button
                      type="button"
                      className="relative flex w-3 flex-shrink-0 items-center justify-center rounded text-foreground/70 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-expanded={!isCollapsed}
                      aria-label={isCollapsed
                        ? t('sessions.expandForks', { session: sessionLabel })
                        : t('sessions.collapseForks', { session: sessionLabel })}
                      onClick={() => toggleForks(session.id)}
                    >
                      <ChevronRight className={cn('h-3 w-3 transition-transform', !isCollapsed && 'rotate-90')} strokeWidth={2.5} aria-hidden="true" />
                    </button>
                  ) : <span className="w-3 flex-shrink-0" aria-hidden="true" />)}
                  <div className="min-w-0 flex-1">{renderSessionRow(session)}</div>
                </div>
              );
            })}
          </div>

          {/*
            더보기는 한 줄만 둔다. 접어 둔 세션이 있으면 먼저 그것을 펼치고, 받아 둔
            세션을 다 보여 준 뒤에야 서버에서 더 받아 온다.
          */}
          {hiddenSessionCount > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-full justify-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowOlderSessions(true)}
            >
              <ChevronDown className="h-3 w-3" />
              {t('sessions.showOlder', {
                count: hiddenSessionCount,
                defaultValue: 'Show {{count}} older sessions',
              })}
            </Button>
          ) : hasMoreSessions ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-full justify-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={loadMoreSessions}
              disabled={isLoadingMoreSessions}
            >
              <ChevronDown className="h-3 w-3" />
              {isLoadingMoreSessions
                ? t('sessions.loadingSessions')
                : t('sessions.showMore')}
            </Button>
          ) : null}

          {canCollapse && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-full justify-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowOlderSessions(false)}
            >
              <ChevronUp className="h-3 w-3" />
              {t('sessions.showRecentOnly', { defaultValue: 'Show recent only' })}
            </Button>
          )}
        </>
      )}

      {/*
        새 세션 버튼은 여기 두지 않는다. 세션이 쌓이면 목록 맨 아래까지 내려야
        누를 수 있었기 때문에, 프로젝트 행의 `+` 아이콘으로 옮겼다.
      */}
    </div>
  );
}
