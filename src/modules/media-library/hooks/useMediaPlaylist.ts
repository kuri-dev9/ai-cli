import { useCallback, useEffect, useState } from 'react';

const storageKey = (projectId: string) => `mediaPlaylist:${projectId}`;

function readStored(projectId: string | null | undefined): string[] {
  if (!projectId) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 미디어 패널의 재생목록. 담은 순서대로 이어서 듣는다.
 *
 * 파일 경로만 담는다. 같은 곡은 한 번만 들어간다 — 지금 몇 번째 곡인지를
 * 경로로 찾으므로 같은 경로가 둘이면 어느 쪽인지 가릴 수 없다.
 *
 * 프로젝트마다 이 브라우저에만 남긴다. 듣다 만 목록이라 다른 기기로 따라갈
 * 이유가 없고, 새로고침이나 패널을 닫았다 열어도 사라지지 않으면 된다.
 */
export function useMediaPlaylist(projectId: string | null | undefined) {
  const [loaded, setLoaded] = useState(() => ({ projectId, paths: readStored(projectId) }));
  // 프로젝트를 바꾸면 그 프로젝트의 목록을 다시 읽는다.
  const paths = loaded.projectId === projectId ? loaded.paths : readStored(projectId);

  useEffect(() => {
    if (!projectId || loaded.projectId !== projectId) {
      return;
    }
    try {
      if (loaded.paths.length > 0) {
        localStorage.setItem(storageKey(projectId), JSON.stringify(loaded.paths));
      } else {
        localStorage.removeItem(storageKey(projectId));
      }
    } catch {
      // 저장하지 못해도 지금 화면의 목록은 그대로 쓴다.
    }
  }, [loaded, projectId]);

  const update = useCallback((change: (previous: string[]) => string[]) => {
    setLoaded((current) => {
      const base = current.projectId === projectId ? current.paths : readStored(projectId);
      return { projectId, paths: change(base) };
    });
  }, [projectId]);

  const add = useCallback((filePath: string) => update((previous) => (
    previous.includes(filePath) ? previous : [...previous, filePath]
  )), [update]);

  const remove = useCallback((filePath: string) => update((previous) => (
    previous.filter((entry) => entry !== filePath)
  )), [update]);

  /** 지운 파일, 또는 지운 폴더 아래의 파일을 모두 뺀다. */
  const removeUnder = useCallback((removedPath: string) => update((previous) => {
    const next = previous.filter((entry) => entry !== removedPath && !entry.startsWith(`${removedPath}/`));
    return next.length === previous.length ? previous : next;
  }), [update]);

  /** 한 칸 위(-1)나 아래(+1)로 옮긴다. */
  const move = useCallback((filePath: string, offset: -1 | 1) => update((previous) => {
    const index = previous.indexOf(filePath);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= previous.length) {
      return previous;
    }
    const next = [...previous];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  }), [update]);

  const clear = useCallback(() => update(() => []), [update]);

  return { paths, add, remove, removeUnder, move, clear };
}
