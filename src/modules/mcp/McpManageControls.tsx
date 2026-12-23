import { ArrowUpCircle, ExternalLink, Globe, Loader2, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { McpManageState } from '@/modules/mcp/hooks/useMcpManageActions';
import { Button, buttonVariants } from '@/shared/ui';

/** Used by McpServers next to the edit button: restart and open the admin page of servers that support the manage API. */
export function McpManageIcons({ manage: { server, isBusy, submit } }: { manage: McpManageState }) {
  const { t } = useTranslation('settings');
  return (
    <>
      {/* 추가 페이지는 지구본, 관리 화면은 바깥 링크 아이콘으로 같은 크기로 둔다. 이름은 마우스를 올리면 보인다. */}
      {[...(server.pages ?? [])].sort((a, b) => Number(a.label === null) - Number(b.label === null)).map((page) => {
        const label = page.label ?? t('mcpManage.open');
        const Icon = page.label ? Globe : ExternalLink;
        return (
          <a
            key={page.url}
            href={page.url}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ size: 'sm', variant: 'ghost', className: 'px-2 text-muted-foreground hover:text-foreground' })}
            title={label}
            aria-label={label}
          >
            <Icon className="h-4 w-4" />
          </a>
        );
      })}
      {server.actions.includes('restart') && (
        <Button
          onClick={() => void submit('restart')}
          disabled={isBusy}
          variant="ghost"
          size="sm"
          className="px-2 text-muted-foreground hover:text-foreground"
          title={t('mcpManage.restart')}
          aria-label={t('mcpManage.restart')}
        >
          <RotateCw className={server.state === 'restarting' ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
        </Button>
      )}
    </>
  );
}

/** Used by McpServers under the server's address: version, progress, failure reason and the update button. */
export function McpManageStatus({ manage: { server, isBusy, error, submit } }: { manage: McpManageState }) {
  const { t } = useTranslation('settings');
  return (
    <div className="mt-1.5 space-y-1 text-xs text-muted-foreground">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {server.version && <span>{t('mcpManage.version', { version: server.version })}</span>}
        {server.latest && <span className="font-medium text-primary">{t('mcpManage.latest', { version: server.latest })}</span>}
        {server.state !== 'idle' && (
          <span className="inline-flex items-center gap-1">
            {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
            {t(`mcpManage.state.${server.state}`)}
            {server.step && ` · ${server.step}`}
          </span>
        )}
        {server.state === 'idle' && server.restartRequired && <span>{t('mcpManage.restartRequired')}</span>}
      </p>
      {server.updateUnavailable && !server.actions.includes('update') && (
        <p className="break-words">{t('mcpManage.updateUnavailable', { reason: server.updateUnavailable })}</p>
      )}
      {server.notice && <p className="break-words text-amber-700 dark:text-amber-400">{t('mcpManage.notice', { notice: server.notice })}</p>}
      {error && <p className="break-words text-red-600 dark:text-red-400">{error}</p>}
      {server.latest && server.actions.includes('update') && (
        <Button size="sm" className="mt-1" disabled={isBusy} onClick={() => void submit('update')}>
          <ArrowUpCircle className="h-3.5 w-3.5" />
          {t('mcpManage.update')}
        </Button>
      )}
    </div>
  );
}
