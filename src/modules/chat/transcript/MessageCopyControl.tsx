import { useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { copyTextToClipboard } from '@/shared/utils';

const COPY_SUCCESS_TIMEOUT_MS = 2000;

/** Icon button that copies a turn as written; rendered by chat's MessageComponent and ReceivedMessageCard. */
export default function MessageCopyControl({ content }: { content: string }) {
  const { t } = useTranslation('chat');
  // 방금 복사했는지. 잠시 체크 표시로 바꿔 알린다.
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const handleCopy = async () => {
    if (!await copyTextToClipboard(content)) return;
    setCopied(true);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), COPY_SUCCESS_TIMEOUT_MS);
  };

  const title = copied ? t('copyMessage.copied') : t('copyMessage.copy');
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <button type="button" onClick={() => void handleCopy()} title={title} aria-label={title} className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground">
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}
