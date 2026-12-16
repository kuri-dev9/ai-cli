import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { FolderPlus } from 'lucide-react';

import type { Project, SidebarProjectListProps } from '@/shared/types';
import { useQuietFolders } from '@/shared/hooks/useQuietFolders';
import { useProjectLocks } from '@/shared/projectLocks';
import { isPathInQuietFolders, setQuietFoldersExpanded } from '@/shared/quietFolders';
import { Input } from '@/shared/ui';
import { getPageTitle } from '@/shared/utils';
import SidebarProjectGroupHeader from '@/modules/sidebar/SidebarProjectGroupHeader';
import SidebarLockedProjectRow from '@/modules/sidebar/SidebarLockedProjectRow';
import SidebarProjectItem from '@/modules/sidebar/SidebarProjectItem';
import SidebarProjectsState from '@/modules/sidebar/SidebarProjectsState';
import SidebarQuietProjectsHeader from '@/modules/sidebar/SidebarQuietProjectsHeader';
import { partitionProjectsByGroup, useProjectGroups } from '@/modules/sidebar/projectGroups';
import {
  DRAG_SCROLL_IDLE_MS,
  computeDragScrollSpeed,
  findScrollableAncestor,
} from '@/modules/sidebar/utils/dragAutoScroll';

/** 드래그 중인 프로젝트를 식별하는 데이터 타입. */
const PROJECT_DRAG_TYPE = 'application/x-project-id';

/** 미분류 영역을 드롭 대상으로 다룰 때 쓰는 키. */
const UNGROUPED = '__ungrouped__';

/**
 * 조용한 프로젝트 행에 넘기는 빈 집합. 안쪽 세션이 돌거나 답이 와도 점을 찍지
 * 않게 한다. 렌더마다 새로 만들면 행의 memo 경계가 깨지므로 하나를 공유한다.
 */
const NO_SESSION_IDS: ReadonlySet<string> = new Set<string>();

/** Rendered by SidebarContent to list the filtered projects, delegating each row to SidebarProjectItem. */
export default function SidebarProjectList({
  projects,
  filteredProjects,
  selectedProject,
  selectedSession,
  isLoading,
  loadingProgress,
  expandedProjects,
  activeRename,
  initialSessionsLoaded,
  currentTime,

  deletingProjects,
  tasksEnabled,
  mcpServerStatus,
  getProjectSessions,
  getProjectLastActivity,
  hasHiddenProviders,
  onLoadMoreSessions,
  loadingMoreProjects,
  activeSessions,
  attentionSessionIds,
  forceExpanded = false,
  isProjectStarred,
  onRenameDraftChange,
  onToggleProject,
  onProjectSelect,
  onToggleStarProject,
  onCancelEditingProject,
  onSaveProjectName,
  onOpenProjectSettings,
  onSessionSelect,
  onDeleteSession,
  onForkSession,
  onMoveSession,
  onNewSession,
  onStartEditingSession,
  onCancelEditingSession,
  onSaveEditingSession,
  t,
}: SidebarProjectListProps) {
  const pageTitle = getPageTitle(selectedProject, selectedSession);
  const {
    groups,
    createGroup,
    renameGroup,
    deleteGroup,
    toggleGroupCollapsed,
    assignProject,
    moveGroup,
    assignments,
  } = useProjectGroups();
  const quietFolders = useQuietFolders();
  const { locks } = useProjectLocks();
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const newGroupInputRef = useRef<HTMLInputElement>(null);
  const listRootRef = useRef<HTMLDivElement>(null);
  /**
   * 드래그 중 자동 스크롤의 진행 상태. 렌더와 무관한 rAF 루프라 전부 ref 로
   * 들고 있는다 — speed 는 dragover 때마다 갱신되고, 루프는 speed 가 0 이
   * 되거나 dragover 가 끊기면 스스로 멈춘다.
   */
  const dragScrollRef = useRef({
    frame: 0,
    speed: 0,
    lastDragOverAt: 0,
    container: null as HTMLElement | null,
  });

  const state = (
    <SidebarProjectsState
      isLoading={isLoading}
      loadingProgress={loadingProgress}
      projectsCount={projects.length}
      filteredProjectsCount={filteredProjects.length}
      t={t}
    />
  );

  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  useEffect(() => {
    if (isCreatingGroup) {
      newGroupInputRef.current?.focus();
    }
  }, [isCreatingGroup]);

  const showProjects = !isLoading && projects.length > 0 && filteredProjects.length > 0;
  // 조용한 폴더가 사용자 그룹보다 우선한다. 그룹에 넣어 둔 프로젝트라도 경로가
  // 규칙에 걸리면 맨 아래 묶음으로 간다 — 새 세션에 끌려 위로 올라오지 않게 하는
  // 것이 이 묶음의 목적이다.
  const quietProjects: Project[] = [];
  const regularProjects: Project[] = [];
  for (const project of filteredProjects) {
    const bucket = isPathInQuietFolders(project.fullPath || project.path, quietFolders.paths)
      ? quietProjects
      : regularProjects;
    bucket.push(project);
  }
  const { ungrouped, byGroup } = partitionProjectsByGroup(regularProjects, {
    groups,
    assignments,
  });

  // 모든 프로젝트 행이 이 함수를 받는다. 렌더마다 새로 만들면 행의 memo 경계가
  // 통째로 깨져서, 한 행의 이름을 고치는 동안 목록 전체가 다시 그려진다.
  const handleDragStart = useCallback((event: DragEvent<HTMLElement>, projectId: string) => {
    event.dataTransfer.setData(PROJECT_DRAG_TYPE, projectId);
    event.dataTransfer.effectAllowed = 'move';
  }, []);

  // 컴포넌트가 사라지면 돌던 자동 스크롤 루프도 같이 멈춘다.
  useEffect(() => {
    const state = dragScrollRef.current;
    return () => {
      if (state.frame) {
        cancelAnimationFrame(state.frame);
        state.frame = 0;
      }
    };
  }, []);

  /**
   * 목록 어디에서든 dragover 가 올라올 때마다 포인터 위치로 스크롤 속도를
   * 다시 정한다. 드롭 허용 여부와는 무관하므로 preventDefault 는 하지 않는다
   * — 그건 각 드롭 대상(그룹 머리글, 미분류 영역)의 몫이다.
   */
  const handleListDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) {
      return;
    }

    const state = dragScrollRef.current;
    state.lastDragOverAt = performance.now();
    if (!state.container) {
      state.container = findScrollableAncestor(listRootRef.current);
    }
    const container = state.container;
    if (!container) {
      return;
    }

    const rect = container.getBoundingClientRect();
    state.speed = computeDragScrollSpeed(event.clientY, rect.top, rect.bottom);

    if (state.speed !== 0 && state.frame === 0) {
      const step = () => {
        const current = dragScrollRef.current;
        const idle = performance.now() - current.lastDragOverAt > DRAG_SCROLL_IDLE_MS;
        if (!current.container || current.speed === 0 || idle) {
          current.frame = 0;
          return;
        }
        current.container.scrollTop += current.speed;
        current.frame = requestAnimationFrame(step);
      };
      state.frame = requestAnimationFrame(step);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>, targetId: string) => {
    if (!event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) {
      return;
    }
    // 기본 동작을 막아야만 드롭이 허용된다.
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTargetId(targetId);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, groupId: string | null) => {
    const projectId = event.dataTransfer.getData(PROJECT_DRAG_TYPE);
    setDropTargetId(null);
    if (!projectId) {
      return;
    }
    event.preventDefault();
    assignProject(projectId, groupId);
  };

  const commitNewGroup = () => {
    const name = newGroupName.trim();
    if (name) {
      createGroup(name);
    }
    setNewGroupName('');
    setIsCreatingGroup(false);
  };

  const renderProject = (project: Project, isQuiet = false) => {
    if (project.lockKey) {
      return <SidebarLockedProjectRow key={project.projectId} name={project.displayName} lockKey={project.lockKey} t={t} />;
    }
    // Both renames are resolved here rather than inside the row, so
    // every other row is handed the same scalars on each keystroke and
    // its memo boundary holds.
    const renamingProject =
      activeRename?.target === 'project' && activeRename.id === project.projectId
        ? activeRename
        : null;
    const renamingSession =
      activeRename?.target === 'session' && activeRename.projectId === project.projectId
        ? activeRename
        : null;

    // React key + per-project state lookups all use the DB `projectId`
    // so they remain stable across renames and session changes.
    return (
      <SidebarProjectItem
        key={project.projectId}
        project={project}
        selectedProject={selectedProject}
        selectedSession={selectedSession}
        isExpanded={forceExpanded || expandedProjects.has(project.projectId)}
        isDeleting={deletingProjects.has(project.projectId)}
        isStarred={isProjectStarred(project.projectId)}
        isEditing={renamingProject !== null}
        renameDraft={renamingProject?.draft ?? ''}
        sessions={getProjectSessions(project)}
        lastActivity={getProjectLastActivity(project)}
        hasHiddenProviders={hasHiddenProviders}
        initialSessionsLoaded={initialSessionsLoaded.has(project.projectId)}
        isLoadingMoreSessions={loadingMoreProjects.has(project.projectId)}
        currentTime={currentTime}
        sessionRenameId={renamingSession?.id ?? null}
        sessionRenameDraft={renamingSession?.draft ?? ''}
        tasksEnabled={tasksEnabled}
        mcpServerStatus={mcpServerStatus}
        onDragStartProject={handleDragStart}
        onRenameDraftChange={onRenameDraftChange}
        onToggleProject={onToggleProject}
        onProjectSelect={onProjectSelect}
        onToggleStarProject={onToggleStarProject}
        onCancelEditingProject={onCancelEditingProject}
        onSaveProjectName={onSaveProjectName}
        onOpenProjectSettings={onOpenProjectSettings}
        onSessionSelect={onSessionSelect}
        onDeleteSession={onDeleteSession}
        onForkSession={onForkSession}
        onMoveSession={onMoveSession}
        onLoadMoreSessions={onLoadMoreSessions}
        activeSessions={isQuiet ? NO_SESSION_IDS : activeSessions}
        attentionSessionIds={isQuiet ? NO_SESSION_IDS : attentionSessionIds}
        onNewSession={onNewSession}
        onStartEditingSession={onStartEditingSession}
        onCancelEditingSession={onCancelEditingSession}
        onSaveEditingSession={onSaveEditingSession}
        t={t}
      />
    );
  };

  return (
      <div
        ref={listRootRef}
        onDragOver={handleListDragOver}
        className="pb-safe-area-inset-bottom md:space-y-1"
      >
        {!showProjects ? (
          state
        ) : (
          <>
            {groups.map((group, index) => {
              const groupProjects = byGroup.get(group.id) ?? [];
              const lockKey = `group:${group.id}`;
              const lock = locks.find((entry) => entry.key === lockKey);
              const isLocked = lock?.isUnlocked === false;

              return (
                <Fragment key={group.id}>
                  <SidebarProjectGroupHeader
                    name={group.name}
                    projectCount={groupProjects.length}
                    collapsed={group.collapsed || isLocked}
                    lockKey={lockKey}
                    lockState={!lock ? 'none' : isLocked ? 'locked' : 'unlocked'}
                    isDropTarget={dropTargetId === group.id}
                    canMoveUp={index > 0}
                    canMoveDown={index < groups.length - 1}
                    onToggleCollapsed={() => toggleGroupCollapsed(group.id)}
                    onRename={(name) => renameGroup(group.id, name)}
                    onDelete={() => deleteGroup(group.id)}
                    onMove={(direction) => moveGroup(group.id, direction)}
                    onDragOver={(event) => handleDragOver(event, group.id)}
                    onDragLeave={() => setDropTargetId(null)}
                    onDrop={(event) => handleDrop(event, group.id)}
                    t={t}
                  />
                  {/*
                    접힌 그룹은 행을 아예 그리지 않는다. 목록을 짧게 만들자고
                    만든 기능이라, 숨기는 대신 높이만 0으로 줄이는 식은 의미가 없다.
                  */}
                  {!group.collapsed && !isLocked && groupProjects.map((project) => renderProject(project))}
                </Fragment>
              );
            })}

            {/*
              그룹을 하나도 만들지 않았다면 이 영역이 곧 기존 화면이다 — 머리글
              없이 프로젝트만 늘어놓는다. 그룹이 생긴 뒤에야 "어디에도 안 속한
              프로젝트"라는 구분이 의미를 갖는다.
            */}
            {groups.length > 0 && (
              <div
                onDragOver={(event) => handleDragOver(event, UNGROUPED)}
                onDragLeave={() => setDropTargetId(null)}
                onDrop={(event) => handleDrop(event, null)}
                className={`mt-2 rounded-lg px-2 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors ${
                  dropTargetId === UNGROUPED
                    ? 'bg-primary/10 text-foreground ring-1 ring-primary/40'
                    : 'text-muted-foreground/60'
                }`}
              >
                {t('sidebar:groups.ungrouped', { defaultValue: 'Ungrouped' })}
                <span className="ml-1.5 font-mono tabular-nums text-muted-foreground/60">
                  {ungrouped.length}
                </span>
              </div>
            )}
            {ungrouped.map((project) => renderProject(project))}

            {isCreatingGroup ? (
              <div className="mt-2 flex items-center gap-1.5 px-2">
                <Input
                  ref={newGroupInputRef}
                  value={newGroupName}
                  placeholder={t('sidebar:groups.namePlaceholder', { defaultValue: 'Group name' })}
                  onChange={(event) => setNewGroupName(event.target.value)}
                  onBlur={commitNewGroup}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      commitNewGroup();
                    }
                    if (event.key === 'Escape') {
                      setNewGroupName('');
                      setIsCreatingGroup(false);
                    }
                  }}
                  className="h-7 px-2 py-0 text-xs"
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setIsCreatingGroup(true)}
                className="mt-2 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground/70 transition-colors hover:bg-accent/40 hover:text-foreground"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                {t('sidebar:groups.create', { defaultValue: 'New group' })}
              </button>
            )}

            {/* 그룹 만들기 버튼보다도 아래, 목록의 진짜 끝에 둔다. */}
            {quietProjects.length > 0 && (
              <>
                <SidebarQuietProjectsHeader
                  projectCount={quietProjects.length}
                  expanded={quietFolders.expanded}
                  onToggleExpanded={() => setQuietFoldersExpanded(!quietFolders.expanded)}
                  t={t}
                />
                {quietFolders.expanded && quietProjects.map((project) => renderProject(project, true))}
              </>
            )}
          </>
        )}
    </div>
  );
}
