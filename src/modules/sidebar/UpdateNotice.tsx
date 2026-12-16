import type { ReactNode } from 'react';
import { AlertTriangle, ArrowUpCircle, CheckCircle2, Loader2, X } from 'lucide-react';

const ICONS = {
  available: <ArrowUpCircle className="h-4 w-4 text-amber-500 dark:text-amber-400" />,
  running: <Loader2 className="h-4 w-4 animate-spin text-amber-500 dark:text-amber-400" />,
  failed: <AlertTriangle className="h-4 w-4 text-amber-500 dark:text-amber-400" />,
  applied: <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />,
};

type UpdateNoticeProps = {
  status: keyof typeof ICONS;
  title: string;
  /** 진행 단계나 실패 이유. */
  details?: (string | null | undefined)[];
  actions?: { label: string; onClick: () => void; disabled?: boolean; primary?: boolean }[];
  close?: { label: string; onClick: () => void };
};

/** Used by the SDK, MCP and server restart notices in SidebarFooter so they share one look. */
export function UpdateNotice({ status, title, details = [], actions = [], close }: UpdateNoticeProps): ReactNode {
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 rounded-lg border border-amber-300/60 bg-amber-50/80 px-2.5 py-2 text-xs text-amber-700 dark:border-amber-700/40 dark:bg-amber-900/15 dark:text-amber-300"
    >
      <span className="flex-shrink-0">{ICONS[status]}</span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        {details.filter(Boolean).map((detail) => <p key={detail} className="mt-0.5 break-words opacity-80">{detail}</p>)}
        {actions.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {actions.map(({ label, onClick, disabled, primary }) => (
              <button
                key={label}
                type="button"
                disabled={disabled}
                onClick={onClick}
                className={primary
                  ? 'rounded-md bg-amber-600 px-2 py-1 font-medium text-white transition-colors hover:bg-amber-700 disabled:opacity-50 dark:bg-amber-700 dark:hover:bg-amber-600'
                  : 'rounded-md px-2 py-1 transition-colors hover:bg-amber-200/60 disabled:opacity-50 dark:hover:bg-amber-800/40'}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {close && (
        <button
          type="button"
          aria-label={close.label}
          onClick={close.onClick}
          className="flex-shrink-0 rounded p-0.5 transition-colors hover:bg-amber-200/60 dark:hover:bg-amber-800/40"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
