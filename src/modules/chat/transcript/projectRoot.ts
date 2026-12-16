import { createContext, createElement, useCallback, useContext } from 'react';
import type { ReactNode } from 'react';

/**
 * 지금 보고 있는 대화의 프로젝트 폴더.
 *
 * 답변에는 `tracks/song.flac` 처럼 프로젝트 기준 상대 경로가 자주 나온다. 서버는
 * 상대 경로를 자기 작업 폴더 기준으로 풀기 때문에 그대로 보내면 엉뚱한 곳을 찾는다.
 * 그래서 채팅 본문이 서버로 경로를 보낼 때 이 폴더를 앞에 붙인다.
 */
const ProjectRootContext = createContext<string | null>(null);

/** 같은 프로젝트의 id. 파일 내용을 받아 오는 API 는 폴더가 아니라 이 값으로 부른다. */
const ProjectIdContext = createContext<string | null>(null);

type ProjectRootProviderProps = {
  root: string | null | undefined;
  projectId?: string | null;
  children: ReactNode;
};

export function ProjectRootProvider({ root, projectId, children }: ProjectRootProviderProps) {
  return createElement(
    ProjectRootContext.Provider,
    { value: root || null },
    createElement(ProjectIdContext.Provider, { value: projectId || null }, children),
  );
}

/** 지금 보고 있는 대화의 프로젝트 id. 대화 화면 밖에서는 null. */
export function useChatProjectId(): string | null {
  return useContext(ProjectIdContext);
}

const isAbsoluteReference = (value: string): boolean =>
  value.startsWith('/') || value.startsWith('~') || value.startsWith('\\\\') || /^[a-zA-Z]:[\\/]/.test(value);

/** 상대 경로면 프로젝트 폴더에 붙이고, 절대 경로(`/`, `~`, `C:\`)는 그대로 둔다. */
export function resolveAgainstProject(root: string | null | undefined, reference: string): string {
  const value = reference.trim();
  if (!root || !value || isAbsoluteReference(value)) {
    return value;
  }
  const base = root.replace(/[\\/]+$/, '');
  // 윈도 경로로만 된 프로젝트면 같은 구분자를 쓴다.
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  return `${base}${separator}${value.replace(/^\.[\\/]/, '')}`;
}

/** 채팅 본문에서 쓰는 경로 보정 함수. 프로젝트 밖(예: 내보내기)에서는 경로를 그대로 둔다. */
export function useProjectPathResolver(): (reference: string) => string {
  const root = useContext(ProjectRootContext);
  return useCallback((reference: string) => resolveAgainstProject(root, reference), [root]);
}
