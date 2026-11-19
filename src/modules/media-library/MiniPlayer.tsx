import { useTranslation } from 'react-i18next';
import { Music, X } from 'lucide-react';

import { PlaybackButtons, PlaybackSeekBar } from '@/modules/media-library/PlaybackControls';
import { playlistIndexOf, stopPlayback, usePlayback } from '@/modules/media-library/playback';

/**
 * 사이드바 아래에 붙는 작은 플레이어.
 *
 * 미디어 패널은 프로젝트마다 열고 닫는 자리라, 패널을 닫거나 다른 프로젝트로
 * 넘어가면 지금 무엇이 울리는지 볼 곳이 없었다. 사이드바는 어느 화면에서나
 * 떠 있으므로 여기서 곡 이름과 재생·넘기기·멈춤만 다룬다. 틀어 둔 곡이 없으면
 * 아무것도 그리지 않는다.
 */
export default function MiniPlayer() {
  const { t } = useTranslation();
  const playback = usePlayback();
  const { current } = playback;
  if (!current) {
    return null;
  }

  const index = playlistIndexOf(playback);

  return (
    <div className="border-t border-border/50 px-3 py-2" data-testid="mini-player">
      <div className="flex min-w-0 items-center gap-1.5">
        <Music className={`h-3.5 w-3.5 shrink-0 ${playback.playing ? 'text-primary' : 'text-muted-foreground'}`} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={current.path}>
          {current.name}
        </span>
        {index >= 0 && (
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
            {index + 1}/{playback.playlist.length}
          </span>
        )}
        <button
          type="button"
          onClick={stopPlayback}
          className="shrink-0 rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title={t('mediaLibrary.stopPlayback')}
          aria-label={t('mediaLibrary.stopPlayback')}
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <PlaybackButtons size="sm" />
        <div className="min-w-0 flex-1">
          <PlaybackSeekBar compact />
        </div>
      </div>
    </div>
  );
}
