import { HelpCircle } from 'lucide-react';
import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';

type AwaitingAnswerBadgeProps = {
  className?: string;
  t: TFunction;
};

/** Rendered by session rows (project list and recents) in place of the spinner while the run waits for the user's answer. */
export default function AwaitingAnswerBadge({ className, t }: AwaitingAnswerBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-violet-700 dark:text-violet-300',
        className,
      )}
    >
      <HelpCircle className="h-3 w-3" aria-hidden="true" />
      {t('sessions.awaitingAnswer')}
    </span>
  );
}
