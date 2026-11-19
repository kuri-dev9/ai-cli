import { useEffect, useState } from 'react';
import type { DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, ListMusic, ListPlus, Music, Pencil, RefreshCw, SkipBack, SkipForward, Trash2, X,
} from 'lucide-react';

import MediaFileEditModal from '@/modules/media-library/MediaFileEditModal';
import MediaPlayer from '@/modules/media-library/MediaPlayer';
import { useMediaFolderContents } from '@/modules/media-library/hooks/useMediaFolderContents';
import { useMediaPlaylist } from '@/modules/media-library/hooks/useMediaPlaylist';
import type { MediaFileEntry } from '@/modules/media-library/hooks/useMediaFolderContents';
import { api } from '@/shared/api';
import { useMediaFolders } from '@/shared/hooks/useMediaFolders';
import { writeMediaFolders } from '@/shared/mediaFolders';
import { formatMediaShortDate } from '@/modules/media-library/utils/mediaMeta';

type MediaLibraryPanelProps = {
  /** 폴더 목록을 어느 프로젝트에서 읽을지. */
  projectId: string | null | undefined;
  /** 바깥에서 열어 준 파일. 목록보다 먼저, 맨 위에 펼쳐 둔다. */
  openedFilePath: string | null;
  onClose: () => void;
};

const kindOf = (contentType: string): 'audio' | 'video' =>
  (contentType.startsWith('video/') ? 'video' : 'audio');

type SortKey = 'date' | 'name';

/**
 * 목록 정렬. 기본은 만든 날짜 내림차순 — 패널은 보통 방금 만든 것을 들으려고
 * 연다. 같은 날짜가 여럿이면 이름으로 갈라 순서가 흔들리지 않게 한다.
 */
function sortFiles(files: MediaFileEntry[], key: SortKey, ascending: boolean): MediaFileEntry[] {
  const direction = ascending ? 1 : -1;
  return [...files].sort((left, right) => {
    if (key === 'name') {
      return left.name.localeCompare(right.name) * direction;
    }
    const byDate = (left.modifiedAt ?? '').localeCompare(right.modifiedAt ?? '');
    return (byDate || left.name.localeCompare(right.name)) * direction;
  });
}

/** 연결한 폴더 아래의 하위 폴더 하나. 파일이 있는 폴더만 생긴다. */
type FolderNode = {
  name: string;
  /** 절대 경로. 접힘 상태·끌어다 놓기·삭제가 모두 이 값으로 폴더를 가리킨다. */
  path: string;
  files: MediaFileEntry[];
  children: FolderNode[];
  /** 안쪽 파일 중 가장 늦은 수정 시각. 날짜순으로 폴더를 줄 세울 때 쓴다. */
  latest: string;
};

/**
 * 연결한 폴더의 파일 목록을 하위 폴더별로 묶는다.
 *
 * 서버는 파일을 `20261116/_raw/곡.flac` 처럼 평평하게 돌려준다. 행마다 그
 * 경로를 다 적으면 날짜 폴더 이름에 곡 제목이 밀려 잘리므로, 폴더는 머리글로
 * 올리고 행에는 파일 이름만 남긴다.
 */
function buildFolderTree(folderPath: string, files: MediaFileEntry[]): FolderNode {
  const root: FolderNode = { name: '', path: folderPath, files: [], children: [], latest: '' };
  for (const file of files) {
    const segments = file.relativePath.split('/');
    segments.pop();
    // 서버가 실제로 연 경로를 기준으로 삼는다 — 설정에 적힌 경로가 링크를
    // 거치면 두 값이 다르다.
    const base = file.path.endsWith(file.relativePath)
      ? file.path.slice(0, file.path.length - file.relativePath.length).replace(/\/+$/, '')
      : folderPath;
    let node = root;
    let nodePath = base;
    for (const segment of segments) {
      nodePath = `${nodePath}/${segment}`;
      let child = node.children.find((entry) => entry.name === segment);
      if (!child) {
        child = { name: segment, path: nodePath, files: [], children: [], latest: '' };
        node.children.push(child);
      }
      node = child;
    }
    node.files.push(file);
  }

  const settle = (node: FolderNode): string => {
    const own = node.files.reduce((latest, file) => (
      (file.modifiedAt ?? '') > latest ? (file.modifiedAt ?? '') : latest
    ), '');
    node.latest = node.children.map(settle).reduce((latest, value) => (value > latest ? value : latest), own);
    return node.latest;
  };
  settle(root);
  return root;
}

function sortFolders(folders: FolderNode[], key: SortKey, ascending: boolean): FolderNode[] {
  const direction = ascending ? 1 : -1;
  return [...folders].sort((left, right) => {
    if (key === 'name') {
      return left.name.localeCompare(right.name) * direction;
    }
    return (left.latest.localeCompare(right.latest) || left.name.localeCompare(right.name)) * direction;
  });
}

const countFiles = (node: FolderNode): number =>
  node.files.length + node.children.reduce((total, child) => total + countFiles(child), 0);

/**
 * Rendered by the project-workspace module beside the workspace content.
 *
 * 설정에 적어 둔 폴더의 음원·영상을 모아 위쪽 목록에 보여주고, 고른 한 곡을
 * 패널 맨 아래 고정된 플레이어에서 재생한다. 예전에는 행마다 플레이어를 펼쳐
 * 여러 곡이 겹쳐 울렸고, 곡이 끝나면 어느 플레이어가 무엇이었는지 알 수 없었다.
 * 대화를 보면서 듣기 위한 자리라 패널은 한 번 열리면 계속 떠 있고, 재생 중에
 * 에디터로 전환해도 소리는 끊기지 않는다.
 */
export default function MediaLibraryPanel({
  projectId,
  openedFilePath,
  onClose,
}: MediaLibraryPanelProps) {
  const { t } = useTranslation();
  const folders = useMediaFolders(projectId);
  const { contents, reload } = useMediaFolderContents(folders);
  // 지금 플레이어에 올라가 있는 한 곡. 한 번에 하나만 울린다.
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  // 같은 곡을 다시 고르면 플레이어를 새로 올려 처음부터 재생한다.
  const [playToken, setPlayToken] = useState(0);
  const [collapsedFolders, setCollapsedFolders] = useState<string[]>([]);
  const playlist = useMediaPlaylist(projectId);
  const [playlistOpen, setPlaylistOpen] = useState(true);
  const [sortKey, setSortKey] = useState<SortKey>('date');
  const [ascending, setAscending] = useState(false);

  // 같은 버튼을 다시 누르면 방향만 뒤집는다.
  const applySort = (key: SortKey) => {
    if (key === sortKey) {
      setAscending((previous) => !previous);
      return;
    }
    setSortKey(key);
    setAscending(key === 'name');
  };

  const SortArrow = ascending ? ArrowUp : ArrowDown;
  // 방금 실패한 파일 작업의 메시지. 다음 작업을 시작하면 지운다.
  const [actionError, setActionError] = useState<string | null>(null);
  // 수정 창을 띄워 둔 파일. null 이면 닫혀 있다.
  const [editing, setEditing] = useState<MediaFileEntry | null>(null);
  // 지금 끌고 있는 파일과, 그 아래 들어온 폴더. 둘 다 끌기가 끝나면 비운다.
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);

  // `removedPath` 는 사라지거나 옮겨 갈 파일, 또는 통째로 지울 폴더다.
  const runFileAction = async (action: () => Promise<Response>, removedPath: string) => {
    setActionError(null);
    try {
      const response = await action();
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        setActionError(body?.error ?? t('mediaLibrary.actionFailed'));
        return;
      }
      // 사라졌거나 옮겨 간 파일을 플레이어에 남겨 두지 않는다.
      setCurrentPath((current) => (
        current === removedPath || current?.startsWith(`${removedPath}/`) ? null : current
      ));
      playlist.removeUnder(removedPath);
      reload();
    } catch {
      setActionError(t('mediaLibrary.actionFailed'));
    }
  };

  // 수정 창이 파일을 바꿨다. 창은 자기 실패를 자기가 말하므로 여기서는
  // 목록을 다시 읽고, 가리키던 파일이 사라진 플레이어만 접는다.
  const handleFileChanged = (replacedPath: string | null) => {
    if (replacedPath) {
      setCurrentPath((current) => (current === replacedPath ? null : current));
      playlist.removeUnder(replacedPath);
    }
    reload();
  };

  // 끌어다 놓아 옮긴다. 같은 폴더로는 놓을 수 없으므로 받지 않는다.
  const canDropInto = (folderPath: string) => draggingPath !== null
    && draggingPath.slice(0, draggingPath.lastIndexOf('/')) !== folderPath;

  const dropInto = (folderPath: string) => {
    const sourcePath = draggingPath;
    setDraggingPath(null);
    setDropFolder(null);
    if (sourcePath) {
      void runFileAction(
        () => api.moveMediaFile(sourcePath, { targetFolder: folderPath }),
        sourcePath,
      );
    }
  };

  // 하위 폴더는 디스크에서 통째로 지운다. 되돌릴 수 없으니 한 번 묻는다.
  const deleteFolder = (folder: FolderNode) => {
    if (!window.confirm(t('mediaLibrary.confirmDeleteFolder', { name: folder.name, count: countFiles(folder) }))) {
      return;
    }
    void runFileAction(() => api.deleteMediaFolder(folder.path), folder.path);
  };

  // 연결한 폴더는 지우지 않고 이 프로젝트의 목록에서만 뺀다. 사라진 폴더가
  // "읽을 수 없습니다" 로 남아 자리를 차지할 때 설정까지 가지 않고 치운다.
  const unlinkFolder = (folderPath: string) => {
    if (!projectId || !window.confirm(t('mediaLibrary.confirmUnlinkFolder', { path: folderPath }))) {
      return;
    }
    writeMediaFolders(projectId, folders.filter((entry) => entry !== folderPath));
  };

  const toggleCollapsed = (folderPath: string) => setCollapsedFolders((list) => (
    list.includes(folderPath)
      ? list.filter((entry) => entry !== folderPath)
      : [...list, folderPath]
  ));

  // 끌고 온 파일을 받는 자리. 연결한 폴더와 하위 폴더가 같은 규칙을 쓴다.
  // 하위 폴더가 받은 놓기는 바깥 폴더까지 올라가지 않게 막는다.
  const dropTargetProps = (folderPath: string) => ({
    onDragOver: (event: DragEvent) => {
      if (!canDropInto(folderPath)) {
        return;
      }
      // 막지 않으면 브라우저가 놓기를 거절한다.
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      setDropFolder(folderPath);
    },
    onDragLeave: (event: DragEvent) => {
      // 안쪽 요소 사이를 지나는 동안에도 떠난 것으로 치지 않는다.
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setDropFolder((current) => current === folderPath ? null : current);
      }
    },
    onDrop: (event: DragEvent) => {
      if (!canDropInto(folderPath)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dropInto(folderPath);
    },
  });

  const playFile = (filePath: string) => {
    setCurrentPath(filePath);
    setPlayToken((token) => token + 1);
  };

  // 지금 곡이 재생목록에 있으면 몇 번째인지. 목록 밖에서 고른 곡이면 -1 이다.
  const playlistIndex = currentPath === null ? -1 : playlist.paths.indexOf(currentPath);

  // 재생목록 안의 곡이 끝나면 다음 곡으로 넘어간다. 목록 밖에서 고른 곡은
  // 그 한 곡만 듣고 멈춘다 — 목록을 듣겠다고 한 적이 없다.
  const playNextInPlaylist = () => {
    const next = playlist.paths[playlistIndex + 1];
    if (playlistIndex >= 0 && next) {
      playFile(next);
    }
  };

  const playPreviousInPlaylist = () => {
    const previous = playlist.paths[playlistIndex - 1];
    if (playlistIndex > 0 && previous) {
      playFile(previous);
    }
  };

  // 바깥(채팅 본문 등)에서 연 파일도 같은 플레이어가 받는다.
  useEffect(() => {
    if (openedFilePath) {
      setCurrentPath(openedFilePath);
      setPlayToken((token) => token + 1);
    }
  }, [openedFilePath]);

  // 플레이어가 크기·수정일을 다시 묻지 않도록 목록에서 아는 값을 찾아 넘긴다.
  const currentEntry = currentPath === null
    ? null
    : (contents ?? [])
      .flatMap((folder) => folder.files)
      .find((file) => file.path === currentPath) ?? null;

  const renderFile = (file: MediaFileEntry, depth: number) => {
    const isCurrent = currentPath === file.path;
    const inPlaylist = playlist.paths.includes(file.path);

    return (
      <li
        key={file.path}
        className={`py-1 pr-2 ${draggingPath === file.path ? 'opacity-50' : ''}`}
        style={{ paddingLeft: `${0.5 + depth * 0.75}rem` }}
        // 다른 폴더 머리글 위에 놓으면 그리로 옮긴다. 목록 안에서 자리를
        // 옮기는 일이라 파일 하나를 통째로 끄는 편이 집기 쉽다.
        draggable
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', file.path);
          setDraggingPath(file.path);
        }}
        onDragEnd={() => {
          setDraggingPath(null);
          setDropFolder(null);
        }}
      >
        <div
          className={`group flex min-w-0 items-center rounded-md hover:bg-muted ${isCurrent ? 'bg-muted' : ''
            }`}
        >
          <button
            type="button"
            onClick={() => playFile(file.path)}
            aria-current={isCurrent ? 'true' : undefined}
            className={`flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm ${isCurrent ? 'font-medium text-foreground' : ''
              }`}
            title={file.path}
          >
            <Music className={`h-3.5 w-3.5 shrink-0 ${isCurrent ? 'text-primary' : 'text-muted-foreground'}`} />
            <span className="min-w-0 flex-1 truncate">{file.name}</span>
            {formatMediaShortDate(file.modifiedAt) && (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {formatMediaShortDate(file.modifiedAt)}
              </span>
            )}
          </button>

          {/* 평소에는 비켜 있다가 행에 손이 닿으면 나온다. 키보드로 짚어도
              보이도록 포커스에도 같이 걸어 둔다. */}
          {/* 이미 담긴 곡은 버튼을 남겨 두되 눌러도 그대로다 — 담겼다는 표시를 겸한다. */}
          <button
            type="button"
            onClick={() => playlist.add(file.path)}
            className={`shrink-0 rounded-md p-1 hover:bg-background ${inPlaylist
              ? 'text-primary'
              : 'text-muted-foreground opacity-0 hover:text-foreground focus:opacity-100 group-hover:opacity-100'
              }`}
            title={t(inPlaylist ? 'mediaLibrary.inPlaylist' : 'mediaLibrary.addToPlaylist')}
            aria-label={t(inPlaylist ? 'mediaLibrary.inPlaylist' : 'mediaLibrary.addToPlaylist')}
          >
            <ListPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setEditing(file)}
            className="mr-1 shrink-0 rounded-md p-1 text-muted-foreground opacity-0 hover:bg-background hover:text-foreground focus:opacity-100 group-hover:opacity-100"
            title={t('mediaLibrary.edit')}
            aria-label={t('mediaLibrary.edit')}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        </div>
      </li>
    );
  };

  // 한 폴더의 안쪽. 곡이 먼저, 하위 폴더가 뒤에 온다 — `_raw` 같은 부산물
  // 폴더가 위에 끼어 정작 들을 곡을 밀어내지 않게 한다.
  const renderFolderBody = (node: FolderNode, depth: number) => (
    <>
      {node.files.length > 0 && (
        <ul className="pb-1">
          {sortFiles(node.files, sortKey, ascending).map((file) => renderFile(file, depth))}
        </ul>
      )}
      {sortFolders(node.children, sortKey, ascending).map((child) => renderSubfolder(child, depth))}
    </>
  );

  const renderSubfolder = (node: FolderNode, depth: number) => {
    const collapsed = collapsedFolders.includes(node.path);
    const Chevron = collapsed ? ChevronRight : ChevronDown;

    return (
      <div
        key={node.path}
        className={dropFolder === node.path ? 'bg-primary/10 ring-1 ring-inset ring-primary' : undefined}
        {...dropTargetProps(node.path)}
      >
        <div
          className="group flex min-w-0 items-center pr-2 hover:bg-muted"
          style={{ paddingLeft: `${0.75 + depth * 0.75}rem` }}
        >
          <button
            type="button"
            onClick={() => toggleCollapsed(node.path)}
            aria-expanded={!collapsed}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs text-muted-foreground"
            title={node.path}
          >
            <Chevron className="h-3 w-3 shrink-0" />
            <span className="min-w-0 flex-1 truncate font-medium">{node.name}</span>
            {canDropInto(node.path) ? (
              <span className="shrink-0 text-primary">{t('mediaLibrary.dropHere')}</span>
            ) : (
              <span className="shrink-0">{countFiles(node)}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => deleteFolder(node)}
            className="ml-1 shrink-0 rounded-md p-1 text-muted-foreground opacity-0 hover:bg-background hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
            title={t('mediaLibrary.deleteFolder')}
            aria-label={t('mediaLibrary.deleteFolder')}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
        {/* 접어도 내리지 않는다 — 아래 연결 폴더와 같은 이유다. */}
        <div className={collapsed ? 'hidden' : undefined}>
          {renderFolderBody(node, depth + 1)}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full w-full flex-col bg-background">
      <div className="flex shrink-0 items-center gap-0.5 border-b border-border px-2 py-1">
        {(['date', 'name'] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => applySort(key)}
            aria-pressed={sortKey === key}
            className={`flex items-center gap-0.5 rounded-md px-1.5 py-1 text-xs hover:bg-muted ${sortKey === key ? 'text-foreground' : 'text-muted-foreground'
              }`}
            title={t(key === 'date' ? 'mediaLibrary.sortByDate' : 'mediaLibrary.sortByName')}
          >
            {t(key === 'date' ? 'mediaLibrary.sortByDate' : 'mediaLibrary.sortByName')}
            {sortKey === key && <SortArrow className="h-3 w-3" />}
          </button>
        ))}

        <div className="ml-auto flex items-center gap-0.5">
        <button
          type="button"
          onClick={reload}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('mediaLibrary.refresh')}
          aria-label={t('mediaLibrary.refresh')}
        >
          <RefreshCw className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('mediaLibrary.close')}
          aria-label={t('mediaLibrary.close')}
        >
          <X className="h-4 w-4" />
        </button>
        </div>
      </div>

      {actionError && (
        <p className="shrink-0 border-b border-border px-3 py-2 text-xs text-red-600 dark:text-red-400">
          {actionError}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {folders.length === 0 && (
          <p className="p-6 text-center text-sm text-muted-foreground">{t('mediaLibrary.empty')}</p>
        )}

        {contents === null && folders.length > 0 && (
          <p className="px-4 py-3 text-xs text-muted-foreground">{t('mediaLibrary.loading')}</p>
        )}

        {(contents ?? []).map((folder) => {
          const collapsed = collapsedFolders.includes(folder.folderPath);
          const Chevron = collapsed ? ChevronRight : ChevronDown;
          const tree = buildFolderTree(folder.folderPath, folder.files);

          const isDropTarget = dropFolder === folder.folderPath;

          return (
            <section
              key={folder.folderPath}
              className={`border-b border-border last:border-b-0 ${isDropTarget ? 'bg-primary/10 ring-1 ring-inset ring-primary' : ''
                }`}
              {...dropTargetProps(folder.folderPath)}
            >
              <div className="group flex min-w-0 items-center pr-2 hover:bg-muted">
                <button
                  type="button"
                  onClick={() => toggleCollapsed(folder.folderPath)}
                  aria-expanded={!collapsed}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-2 pl-3 text-left"
                  title={folder.folderPath}
                >
                  <Chevron className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  {/* 끝이 아니라 앞을 자른다. 연결한 폴더들이 흔히 같은 이름으로
                      끝나므로(`…/tracks`), 구분되는 쪽은 앞이 아니라 뒤다. */}
                  <span
                    className="min-w-0 flex-1 truncate text-left text-sm font-medium"
                    style={{ direction: 'rtl' }}
                  >
                    &lrm;{folder.folderPath}
                  </span>
                  {/* 끌고 있는 동안만 받을 수 있다고 말해 준다. 끌어다 놓기는
                      말해 주지 않으면 아무도 찾지 못하는 기능이다. */}
                  {canDropInto(folder.folderPath) ? (
                    <span className="shrink-0 text-xs text-primary">{t('mediaLibrary.dropHere')}</span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">{folder.files.length}</span>
                  )}
                </button>
                {/* 연결한 폴더는 디스크에서 지우지 않는다 — 목록에서만 뺀다. */}
                <button
                  type="button"
                  onClick={() => unlinkFolder(folder.folderPath)}
                  className="ml-1 shrink-0 rounded-md p-1 text-muted-foreground opacity-0 hover:bg-background hover:text-foreground focus:opacity-100 group-hover:opacity-100"
                  title={t('mediaLibrary.unlinkFolder')}
                  aria-label={t('mediaLibrary.unlinkFolder')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* 접을 때 숨기기만 하고 내리지 않는다. 목록을 들어내면 그 안에서
                  재생 중이던 플레이어까지 사라져 노래가 끊긴다. */}
              <div className={`pb-1 ${collapsed ? 'hidden' : ''}`}>
                {folder.error && (
                  <p className="px-4 pb-3 text-xs text-muted-foreground">
                    {t('mediaLibrary.folderUnavailable')}
                  </p>
                )}
                {!folder.error && folder.files.length === 0 && (
                  <p className="px-4 pb-3 text-xs text-muted-foreground">
                    {t('mediaLibrary.folderEmpty')}
                  </p>
                )}
                {renderFolderBody(tree, 0)}
              </div>
            </section>
          );
        })}
      </div>

      {/* 플레이어는 목록 밖, 패널 맨 아래에 붙여 둔다. 목록을 접거나 끝까지
          스크롤해도 지금 무엇이 울리는지가 제목과 함께 그대로 남는다. */}
      {/* 재생목록. 목록과 플레이어 사이에 두고, 길어지면 제 안에서만 스크롤한다. */}
      {playlist.paths.length > 0 && (
        <div className="shrink-0 border-t border-border bg-background">
          <div className="flex items-center gap-1 px-3 py-1.5">
            <button
              type="button"
              onClick={() => setPlaylistOpen((open) => !open)}
              aria-expanded={playlistOpen}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium"
            >
              {playlistOpen
                ? <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                : <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />}
              <ListMusic className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{t('mediaLibrary.playlist')}</span>
              <span className="shrink-0 text-muted-foreground">
                {playlistIndex >= 0 ? `${playlistIndex + 1}/${playlist.paths.length}` : playlist.paths.length}
              </span>
            </button>
            {playlistIndex < 0 && (
              <button
                type="button"
                onClick={() => playFile(playlist.paths[0])}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-primary hover:bg-muted"
              >
                {t('mediaLibrary.playPlaylist')}
              </button>
            )}
            <button
              type="button"
              onClick={playPreviousInPlaylist}
              disabled={playlistIndex <= 0}
              className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
              title={t('mediaLibrary.previousTrack')}
              aria-label={t('mediaLibrary.previousTrack')}
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={playNextInPlaylist}
              disabled={playlistIndex < 0 || playlistIndex >= playlist.paths.length - 1}
              className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
              title={t('mediaLibrary.nextTrack')}
              aria-label={t('mediaLibrary.nextTrack')}
            >
              <SkipForward className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={playlist.clear}
              className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              title={t('mediaLibrary.clearPlaylist')}
              aria-label={t('mediaLibrary.clearPlaylist')}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          {playlistOpen && (
            <ol className="max-h-40 overflow-y-auto pb-1" data-testid="media-playlist">
              {playlist.paths.map((filePath, index) => {
                const isCurrent = index === playlistIndex;
                return (
                  <li key={filePath} className="group flex min-w-0 items-center px-2">
                    <button
                      type="button"
                      onClick={() => playFile(filePath)}
                      aria-current={isCurrent ? 'true' : undefined}
                      className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-muted ${isCurrent ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'
                        }`}
                      title={filePath}
                    >
                      <span className="w-4 shrink-0 text-right tabular-nums">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{filePath.split('/').pop()}</span>
                    </button>
                    <div className="flex shrink-0 items-center opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => playlist.move(filePath, -1)}
                        disabled={index === 0}
                        className="rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                        title={t('mediaLibrary.moveUp')}
                        aria-label={t('mediaLibrary.moveUp')}
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => playlist.move(filePath, 1)}
                        disabled={index === playlist.paths.length - 1}
                        className="rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                        title={t('mediaLibrary.moveDown')}
                        aria-label={t('mediaLibrary.moveDown')}
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => playlist.remove(filePath)}
                        className="rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        title={t('mediaLibrary.removeFromPlaylist')}
                        aria-label={t('mediaLibrary.removeFromPlaylist')}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}

      {currentPath && (
        <div className="shrink-0 border-t border-border bg-background p-3">
          <div className="flex min-w-0 items-center gap-2 pb-1">
            <p className="min-w-0 flex-1 truncate text-sm font-medium" title={currentPath}>
              {currentEntry?.name ?? currentPath.split('/').pop()}
            </p>
            <button
              type="button"
              onClick={() => setCurrentPath(null)}
              className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              title={t('mediaLibrary.stopPlayback')}
              aria-label={t('mediaLibrary.stopPlayback')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {/* 고른 곡이 바뀌면 플레이어를 새로 올린다 — 같은 곡을 다시 골랐을
              때도 처음부터 들려야 하므로 토큰까지 열쇠에 넣는다. */}
          <MediaPlayer
            key={`${currentPath}#${playToken}`}
            filePath={currentPath}
            kind={currentEntry
              ? kindOf(currentEntry.contentType)
              : (/\.(mp4|webm|mov|m4v|ogv)$/i.test(currentPath) ? 'video' : 'audio')}
            size={currentEntry?.size ?? null}
            modifiedAt={currentEntry?.modifiedAt ?? null}
            autoPlay
            onEnded={playNextInPlaylist}
          />
        </div>
      )}

      {editing && (
        <MediaFileEditModal
          file={editing}
          folders={folders}
          onChanged={handleFileChanged}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
