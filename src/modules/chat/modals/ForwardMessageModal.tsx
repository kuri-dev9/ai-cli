import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2 } from 'lucide-react';

import { api } from '@/shared/api';
import type { ChatMessage, SignalTarget } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';
import ChatMessageFiles from '@/modules/chat/transcript/ChatMessageFiles';
import ChatMessageImages from '@/modules/chat/transcript/ChatMessageImages';
import { forwardMessage } from '@/modules/chat/utils/forwardMessage';
import { describeTarget, filterSignalTargets } from '@/modules/chat/utils/signalTargets';

type ForwardMessageModalProps = {
  /** 옮길 글. null 이면 닫혀 있다. */
  message: ChatMessage | null;
  sourceSessionId: string | null;
  projectId?: string | null;
  onClose: () => void;
  onOpenTarget?: (sessionId: string) => void;
  /** 있으면 "이 대화에서는 빼기" 를 고를 수 있고, 골라서 보낸 뒤에 부른다. */
  onRemoveFromSource?: (message: ChatMessage) => void;
};

/**
 * Rendered by ChatInterface and (through the chat barrel) RoomInterface: 잘못 보낸 글을 그림·파일째
 * 다른 대화나 룸으로 보낸다. 보내기에 성공한 뒤에만 원래 대화를 건드린다.
 */
export default function ForwardMessageModal({ message, onClose, ...props }: ForwardMessageModalProps) {
  const { t } = useTranslation('chat');
  return (
    <Dialog open={message !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-lg p-5" aria-label={t('forward.title')}>
        {message && <ForwardMessageForm message={message} onClose={onClose} {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function ForwardMessageForm({ message, sourceSessionId, projectId, onClose, onOpenTarget, onRemoveFromSource }: ForwardMessageModalProps & { message: ChatMessage }) {
  const { t } = useTranslation('chat');
  // 받을 수 있는 대화. 읽는 중이면 null.
  const [targets, setTargets] = useState<SignalTarget[] | null>(null);
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<SignalTarget | null>(null);
  // 원래 대화에서도 뺄지. 잘못 보낸 글이라 기본으로 켠다.
  const [removeFromSource, setRemoveFromSource] = useState(true);
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const payload = await (await api.scheduledMessages.targets()).json();
        if (!cancelled) setTargets(Array.isArray(payload?.data) ? payload.data : []);
      } catch (error) {
        console.error('Failed to load forward targets:', error);
        if (!cancelled) setTargets([]);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const visibleTargets = useMemo(
    () => filterSignalTargets(targets ?? [], sourceSessionId, query),
    [query, sourceSessionId, targets],
  );

  const send = async () => {
    if (!target) return;
    setStatus('sending');
    try {
      await forwardMessage(message, target);
    } catch (error) {
      console.error('Failed to forward message:', error);
      setStatus('failed');
      return;
    }
    setStatus('sent');
    if (removeFromSource) onRemoveFromSource?.(message);
  };

  if (status === 'sent' && target) {
    return (
      <div className="space-y-4">
        <DialogTitle>{t('forward.title')}</DialogTitle>
        <p role="status" className="flex items-center gap-2 text-sm">
          <Check className="h-4 w-4 flex-none text-green-600 dark:text-green-400" />
          {t('forward.sent', { target: describeTarget(target) })}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{t('forward.close')}</Button>
          {onOpenTarget && (
            <Button type="button" size="sm" onClick={() => { onClose(); onOpenTarget(target.sessionId); }}>
              {t('forward.openTarget')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <DialogTitle>{t('forward.title')}</DialogTitle>
      <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border border-border bg-muted/40 p-3 text-sm">
        {message.content && <p className="line-clamp-4 whitespace-pre-wrap break-words">{message.content}</p>}
        {Boolean(message.images?.length) && <ChatMessageImages images={message.images!} projectId={projectId} align="start" />}
        {Boolean(message.files?.length) && <ChatMessageFiles files={message.files!} />}
      </div>
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('schedule.target.search')}
        aria-label={t('schedule.target.search')}
      />
      <div className="max-h-60 space-y-0.5 overflow-y-auto">
        {targets === null && <Loader2 className="mx-auto h-4 w-4 animate-spin text-muted-foreground" />}
        {targets !== null && visibleTargets.length === 0 && (
          <p className="px-2 py-1 text-xs text-muted-foreground">{t('schedule.target.none')}</p>
        )}
        {visibleTargets.map((candidate) => (
          <button
            key={candidate.sessionId}
            type="button"
            aria-pressed={target?.sessionId === candidate.sessionId}
            onClick={() => setTarget(candidate)}
            className={cn(
              'block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-accent',
              target?.sessionId === candidate.sessionId && 'bg-primary/15',
            )}
          >
            <span className="block truncate text-sm">{describeTarget(candidate)}</span>
            <span className="block text-xs text-muted-foreground">
              {candidate.isRoom ? `${t('schedule.target.room')} · ` : ''}{candidate.provider} #{candidate.shortId}
            </span>
          </button>
        ))}
      </div>
      {onRemoveFromSource && (
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={removeFromSource}
            onChange={(event) => setRemoveFromSource(event.target.checked)}
            className="mt-0.5 h-4 w-4 accent-primary"
          />
          <span>
            {t('forward.remove')}
            <span className="block text-xs text-muted-foreground">{t('forward.removeHint')}</span>
          </span>
        </label>
      )}
      {status === 'failed' && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t('forward.failed')}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>{t('forward.cancel')}</Button>
        <Button type="button" size="sm" onClick={() => void send()} disabled={!target || status === 'sending'}>
          {status === 'sending' && <Loader2 className="h-4 w-4 animate-spin" />}
          {t('forward.send')}
        </Button>
      </div>
    </div>
  );
}
