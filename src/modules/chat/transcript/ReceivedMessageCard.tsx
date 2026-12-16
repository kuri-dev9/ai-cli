import { GitBranchIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { Markdown } from '@/modules/chat/transcript/Markdown';
import MessageCopyControl from '@/modules/chat/transcript/MessageCopyControl';
import type { ReceivedMessage } from '@/modules/chat/utils/receivedMessage';
import { SPEAKER_COLORS } from '@/shared/constants';
import { cn } from '@/shared/utils';

/** 같은 대화에서 온 글은 늘 같은 색이 되도록 주소로 고른다. */
const senderColor = (address: string | undefined) => {
  const sum = [...(address ?? '')].reduce((total, letter) => total * 31 + letter.charCodeAt(0), 0);
  return SPEAKER_COLORS[sum % SPEAKER_COLORS.length];
};

type ReceivedMessageCardProps = {
  received: ReceivedMessage;
  time: string;
  /** 여기서 분기. 분기할 수 없는 대화면 없다. */
  onFork?: () => void;
};

/**
 * Rendered by chat's MessageComponent for a turn that another conversation
 * sent: a card like a room participant's, with the sender's colour down its side.
 */
export default function ReceivedMessageCard({ received, time, onFork }: ReceivedMessageCardProps) {
  const { t } = useTranslation('chat');
  const isExporting = useIsExportingTranscript();
  const color = senderColor(received.address);
  const isProblem = received.kind === 'undelivered' || Boolean(received.problem);

  return (
    <section className={cn('group w-full rounded-lg border border-l-4 border-border/50 bg-muted/[0.06]', isProblem ? 'border-l-red-500/70' : color.bar)}>
      <header className="sticky top-0 z-10 flex items-center gap-2 rounded-t-lg border-b border-border/40 bg-background/90 px-3 py-1.5 text-xs text-muted-foreground backdrop-blur">
        <span className={cn('h-2 w-2 shrink-0 rounded-full', isProblem ? 'bg-red-500' : color.dot)} aria-hidden />
        {/* 제목은 첫 질문이라 겹치기 쉬워, 어느 프로젝트인지를 먼저 보인다. */}
        <span title={received.project ?? received.title} className={cn('min-w-0 truncate text-sm font-semibold', !isProblem && color.text)}>{received.project ?? received.title}</span>
        {received.project && <span title={received.title} className="min-w-0 truncate">{received.title}</span>}
        {received.address && <span className="shrink-0 font-mono text-[11px]">#{received.address}</span>}
        <span className="shrink-0 rounded bg-muted px-1.5 text-[10px]">{t(`message.received.${received.kind}`)}</span>
        {received.problem && (
          <span className="shrink-0 rounded bg-red-500/10 px-1.5 text-[10px] text-red-600 dark:text-red-400">{t(`message.received.${received.problem}`)}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {!isExporting && (
            <span className="flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
              {onFork && (
                <button type="button" onClick={onFork} title={t('message.forkFromHere')} aria-label={t('message.forkFromHere')} className="rounded p-1 hover:text-foreground">
                  <GitBranchIcon className="h-3.5 w-3.5" />
                </button>
              )}
              <MessageCopyControl content={received.body} />
            </span>
          )}
          <span className="text-[11px]">{time}</span>
        </span>
      </header>
      <div dir="auto" className="break-words px-3 py-2 text-sm">
        <Markdown breaks className="prose prose-sm max-w-none font-sans dark:prose-invert">{received.body}</Markdown>
      </div>
    </section>
  );
}
