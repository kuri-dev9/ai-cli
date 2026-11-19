import { useSyncExternalStore } from 'react';

import { mediaStreamUrl } from '@/shared/api';

/**
 * 앱 전체에 하나뿐인 오디오 재생기.
 *
 * 예전에는 미디어 패널 안의 `<audio>` 가 소리를 냈다. 그래서 패널을 닫거나
 * 다른 프로젝트로 넘어가 패널이 내려가면 노래도 같이 끊겼다. 이제 소리는
 * 화면 어디에도 붙어 있지 않은 `Audio` 객체 하나가 내고, 패널과 사이드바의
 * 미니 플레이어는 이 상태를 읽고 조작하기만 한다. 어느 화면이 사라져도
 * 소리는 이어진다.
 *
 * 영상은 그림이 화면에 붙어 있어야 하므로 여기서 다루지 않는다.
 */

export type NowPlaying = {
  path: string;
  name: string;
  /** 목록에서 이미 아는 값. 모르면 null — 화면이 HEAD 로 따로 묻는다. */
  size: number | null;
  modifiedAt: string | null;
};

export type PlaybackState = {
  current: NowPlaying | null;
  playing: boolean;
  /** 초 단위 재생 위치와 길이. 길이는 메타데이터를 읽기 전까지 null. */
  position: number;
  duration: number | null;
  volume: number;
  muted: boolean;
  /** 재생목록. 담은 순서대로 이어 듣는다. 같은 곡은 한 번만 들어간다. */
  playlist: string[];
  /** 브라우저가 이 파일을 열지 못했다. */
  failed: boolean;
};

const PLAYLIST_STORAGE_KEY = 'mediaPlaylist';

function readStoredPlaylist(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PLAYLIST_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function storePlaylist(paths: string[]): void {
  try {
    if (paths.length > 0) {
      localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(paths));
    } else {
      localStorage.removeItem(PLAYLIST_STORAGE_KEY);
    }
  } catch {
    // 저장하지 못해도 지금 탭의 목록은 그대로 쓴다.
  }
}

let state: PlaybackState = {
  current: null,
  playing: false,
  position: 0,
  duration: null,
  volume: 1,
  muted: false,
  // 재생목록은 이 브라우저에 남긴다. 새로고침해도 이어서 들을 수 있다.
  playlist: typeof localStorage === 'undefined' ? [] : readStoredPlaylist(),
  failed: false,
};

const listeners = new Set<() => void>();

function setState(patch: Partial<PlaybackState>): void {
  state = { ...state, ...patch };
  if (patch.playlist) {
    storePlaylist(patch.playlist);
  }
  listeners.forEach((listener) => listener());
}

const fileName = (filePath: string) => filePath.split('/').pop() ?? filePath;

let audio: HTMLAudioElement | null = null;

/** 처음 쓸 때 만든다. 시험 환경처럼 `Audio` 가 없으면 상태만 바뀐다. */
function getAudio(): HTMLAudioElement | null {
  if (audio || typeof Audio === 'undefined') {
    return audio;
  }

  audio = new Audio();
  audio.preload = 'metadata';
  audio.addEventListener('play', () => setState({ playing: true }));
  audio.addEventListener('pause', () => setState({ playing: false }));
  audio.addEventListener('loadedmetadata', () => {
    setState({ duration: Number.isFinite(audio?.duration) ? audio?.duration ?? null : null });
  });
  audio.addEventListener('timeupdate', () => setState({ position: audio?.currentTime ?? 0 }));
  audio.addEventListener('volumechange', () => {
    setState({ volume: audio?.volume ?? 1, muted: audio?.muted ?? false });
  });
  audio.addEventListener('error', () => {
    // 멈추면서 src 를 비울 때도 error 가 난다. 고른 곡이 있을 때만 실패다.
    if (state.current) {
      setState({ failed: true, playing: false });
    }
  });
  audio.addEventListener('ended', () => {
    setState({ playing: false });
    playNext();
  });
  return audio;
}

/** 시각화처럼 실제 엘리먼트가 필요한 쪽에 넘긴다. 만들지는 않는다. */
export function getPlaybackAudio(): HTMLAudioElement | null {
  return audio;
}

function startAudio(element: HTMLAudioElement): void {
  try {
    // 자동 재생 정책에 막히면 그냥 멈춘 채로 둔다. 재생 버튼으로 다시 누를 수 있다.
    void element.play()?.catch(() => setState({ playing: false }));
  } catch {
    setState({ playing: false });
  }
}

function updateMediaSession(current: NowPlaying | null): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') {
    return;
  }
  navigator.mediaSession.metadata = current ? new MediaMetadata({ title: current.name }) : null;
}

/** 한 곡을 처음부터 튼다. 같은 곡을 다시 골라도 처음부터다. */
export function playMedia(filePath: string, meta: Partial<Omit<NowPlaying, 'path'>> = {}): void {
  const current: NowPlaying = {
    path: filePath,
    name: meta.name ?? fileName(filePath),
    size: meta.size ?? null,
    modifiedAt: meta.modifiedAt ?? null,
  };
  setState({ current, position: 0, duration: null, failed: false });
  updateMediaSession(current);

  const element = getAudio();
  // 열 때마다 만든다 — 토큰이 갱신된 뒤 틀어도 새 토큰을 쓴다.
  const url = mediaStreamUrl(filePath);
  if (!element || !url) {
    return;
  }
  element.src = url;
  startAudio(element);
}

export function togglePlayback(): void {
  const element = getAudio();
  if (!element || !state.current) {
    return;
  }
  if (element.paused) {
    startAudio(element);
  } else {
    element.pause();
  }
}

/** 소리를 끄고 플레이어를 내린다. 재생목록은 그대로 둔다. */
export function stopPlayback(): void {
  if (audio) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  setState({ current: null, playing: false, position: 0, duration: null, failed: false });
  updateMediaSession(null);
}

export function seekTo(seconds: number): void {
  if (audio && Number.isFinite(seconds)) {
    audio.currentTime = seconds;
    setState({ position: seconds });
  }
}

export function setPlaybackVolume(volume: number): void {
  if (audio) {
    audio.volume = Math.min(1, Math.max(0, volume));
    audio.muted = false;
  }
}

export function toggleMute(): void {
  if (audio) {
    audio.muted = !audio.muted;
  }
}

/** 지금 곡이 재생목록의 몇 번째인지. 목록 밖에서 고른 곡이면 -1. */
export function playlistIndexOf(snapshot: PlaybackState): number {
  return snapshot.current ? snapshot.playlist.indexOf(snapshot.current.path) : -1;
}

/**
 * 재생목록의 다음 곡. 목록 밖에서 고른 곡은 그 한 곡만 듣고 멈춘다 —
 * 목록을 듣겠다고 한 적이 없다.
 */
export function playNext(): void {
  const index = playlistIndexOf(state);
  const next = state.playlist[index + 1];
  if (index >= 0 && next) {
    playMedia(next);
  }
}

export function playPrevious(): void {
  const index = playlistIndexOf(state);
  const previous = state.playlist[index - 1];
  if (index > 0 && previous) {
    playMedia(previous);
  }
}

export function addToPlaylist(filePath: string): void {
  if (!state.playlist.includes(filePath)) {
    setState({ playlist: [...state.playlist, filePath] });
  }
}

export function removeFromPlaylist(filePath: string): void {
  setState({ playlist: state.playlist.filter((entry) => entry !== filePath) });
}

/** 한 칸 위(-1)나 아래(+1)로 옮긴다. */
export function movePlaylistEntry(filePath: string, offset: -1 | 1): void {
  const index = state.playlist.indexOf(filePath);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= state.playlist.length) {
    return;
  }
  const next = [...state.playlist];
  [next[index], next[target]] = [next[target], next[index]];
  setState({ playlist: next });
}

export function clearPlaylist(): void {
  setState({ playlist: [] });
}

/**
 * 지우거나 옮긴 파일, 또는 지운 폴더 아래의 것을 재생기에서 모두 뗀다.
 * 사라진 파일을 계속 틀거나 목록에 남겨 두지 않는다.
 */
export function forgetMediaUnder(removedPath: string): void {
  const isUnder = (entry: string) => entry === removedPath || entry.startsWith(`${removedPath}/`);
  if (state.current && isUnder(state.current.path)) {
    stopPlayback();
  }
  if (state.playlist.some(isUnder)) {
    setState({ playlist: state.playlist.filter((entry) => !isUnder(entry)) });
  }
}

// 키보드의 미디어 키와 OS 의 재생 위젯에서도 다음·이전 곡으로 넘긴다.
if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('nexttrack', playNext);
    navigator.mediaSession.setActionHandler('previoustrack', playPrevious);
  } catch {
    // 지원하지 않는 동작이면 넘어간다.
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getPlaybackState = (): PlaybackState => state;

export function usePlayback(): PlaybackState {
  return useSyncExternalStore(subscribe, getPlaybackState, getPlaybackState);
}
