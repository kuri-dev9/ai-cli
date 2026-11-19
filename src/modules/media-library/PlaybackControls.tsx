import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Pause, Play, SkipBack, SkipForward, Volume2, VolumeX, X } from 'lucide-react';

import { formatFileSize } from '@/modules/file-tree';
import { useAudioVisualizer } from '@/modules/media-library/hooks/useAudioVisualizer';
import { useMediaFileMetadata } from '@/modules/media-library/hooks/useMediaFileMetadata';
import {
  getPlaybackAudio,
  playlistIndexOf,
  playNext,
  playPrevious,
  seekTo,
  setPlaybackVolume,
  stopPlayback,
  toggleMute,
  togglePlayback,
  usePlayback,
} from '@/modules/media-library/playback';
import type { NowPlaying } from '@/modules/media-library/playback';
import { formatMediaBitrate, formatMediaDate, formatMediaDuration } from '@/modules/media-library/utils/mediaMeta';

const iconButton = 'shrink-0 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30';

/** 곡 이름 아래 한 줄: 크기·길이·비트레이트·수정 시각. */
function NowPlayingFacts({ current, duration }: { current: NowPlaying; duration: number | null }) {
  const { i18n } = useTranslation();
  const metadata = useMediaFileMetadata(current.path, { size: current.size, modifiedAt: current.modifiedAt });
  const facts = [
    metadata.size === null ? null : formatFileSize(metadata.size),
    formatMediaDuration(duration),
    formatMediaBitrate(metadata.size, duration),
    formatMediaDate(metadata.modifiedAt, i18n.language),
  ].filter((fact): fact is string => Boolean(fact));

  return facts.length > 0
    ? <p className="truncate text-xs text-muted-foreground">{facts.join(' · ')}</p>
    : null;
}

/** 재생 위치 막대. 끌면 그 자리로 옮긴다. */
export function PlaybackSeekBar({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const playback = usePlayback();
  const duration = playback.duration ?? 0;

  return (
    <div className="flex min-w-0 items-center gap-2">
      {!compact && (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {formatMediaDuration(playback.position) ?? '0:00'}
        </span>
      )}
      <input
        type="range"
        min={0}
        max={duration || 1}
        step={0.1}
        value={Math.min(playback.position, duration || 1)}
        disabled={!duration}
        onChange={(event) => seekTo(Number(event.target.value))}
        className={`min-w-0 flex-1 accent-primary ${compact ? 'h-1' : 'h-1.5'}`}
        aria-label={t('mediaLibrary.seek')}
      />
      {!compact && (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {formatMediaDuration(playback.duration) ?? '--:--'}
        </span>
      )}
    </div>
  );
}

/** 이전 · 재생/일시정지 · 다음. 패널과 미니 플레이어가 같이 쓴다. */
export function PlaybackButtons({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const { t } = useTranslation();
  const playback = usePlayback();
  const index = playlistIndexOf(playback);
  const iconSize = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const PlayIcon = playback.playing ? Pause : Play;

  return (
    <div className="flex shrink-0 items-center">
      <button
        type="button"
        onClick={playPrevious}
        disabled={index <= 0}
        className={iconButton}
        title={t('mediaLibrary.previousTrack')}
        aria-label={t('mediaLibrary.previousTrack')}
      >
        <SkipBack className={iconSize} />
      </button>
      <button
        type="button"
        onClick={togglePlayback}
        className={`${iconButton} text-foreground`}
        title={t(playback.playing ? 'mediaLibrary.pause' : 'mediaLibrary.play')}
        aria-label={t(playback.playing ? 'mediaLibrary.pause' : 'mediaLibrary.play')}
      >
        <PlayIcon className={size === 'sm' ? 'h-4 w-4' : 'h-5 w-5'} />
      </button>
      <button
        type="button"
        onClick={playNext}
        disabled={index < 0 || index >= playback.playlist.length - 1}
        className={iconButton}
        title={t('mediaLibrary.nextTrack')}
        aria-label={t('mediaLibrary.nextTrack')}
      >
        <SkipForward className={iconSize} />
      </button>
    </div>
  );
}

/**
 * 미디어 패널 아래쪽의 큰 플레이어. 소리는 전역 재생기가 내고, 이것은 그
 * 상태를 보여주고 조작할 뿐이다 — 패널이 닫혀도 노래는 이어진다.
 */
export default function PlaybackControls() {
  const { t } = useTranslation();
  const playback = usePlayback();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 재생기는 첫 곡을 틀 때 만들어진다. 곡이 바뀌면 다시 집어 시각화에 넘긴다.
  const currentPath = playback.current?.path ?? null;
  const audioRef = useMemo(() => ({ current: currentPath ? getPlaybackAudio() : null }), [currentPath]);
  useAudioVisualizer(audioRef, canvasRef, true);

  const { current } = playback;
  if (!current) {
    return null;
  }

  const VolumeIcon = playback.muted || playback.volume === 0 ? VolumeX : Volume2;

  return (
    <div className="shrink-0 border-t border-border bg-background p-3" data-testid="playback-controls">
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-medium" title={current.path}>
          {current.name}
        </p>
        <button
          type="button"
          onClick={stopPlayback}
          className={iconButton}
          title={t('mediaLibrary.stopPlayback')}
          aria-label={t('mediaLibrary.stopPlayback')}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <NowPlayingFacts current={current} duration={playback.duration} />
      {playback.failed && (
        <p className="text-xs text-red-600 dark:text-red-400">{t('mediaLibrary.unsupported')}</p>
      )}

      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="mt-1 block h-8 w-full text-blue-500/70 dark:text-blue-400/70"
      />
      <PlaybackSeekBar />

      <div className="mt-1 flex items-center gap-2">
        <PlaybackButtons />
        <div className="ml-auto flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={toggleMute}
            className={iconButton}
            title={t('mediaLibrary.mute')}
            aria-label={t('mediaLibrary.mute')}
          >
            <VolumeIcon className="h-4 w-4" />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={playback.muted ? 0 : playback.volume}
            onChange={(event) => setPlaybackVolume(Number(event.target.value))}
            className="h-1 w-20 accent-primary"
            aria-label={t('mediaLibrary.volume')}
          />
        </div>
      </div>
    </div>
  );
}
