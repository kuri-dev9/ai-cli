import { useState } from 'react';
import type { TFunction } from 'i18next';

import { UpdateNotice } from '@/modules/sidebar/UpdateNotice';
import { useManagedMcpServers } from '@/shared/hooks/useManagedMcpServers';
import type { ManagedMcpServer } from '@/shared/types';

/** Used by SidebarFooter to announce new versions of the user's own MCP servers; settings has the full controls. */
export function McpUpdateBanner({ t }: { t: TFunction }) {
  const { servers, skipped, runAction, skipVersion } = useManagedMcpServers();
  // 요청을 보내고 서버 상태가 바뀌어 돌아오기까지 또 누르지 못하게 한다.
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 요청 자체가 거절된 이유. 서버 상태에는 남지 않는다.
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  // 재시작만 하는 중이거나 잠깐 꺼진 것은 설정 화면에서 본다. 여기는 업데이트만 알린다.
  const notices = servers.filter((server) => (
    server.state === 'updating'
    || server.restartRequired
    || (server.latest !== null && server.state !== 'offline' && skipped[server.id] !== server.latest)
  ));
  if (notices.length === 0) return null;

  const submit = async (server: ManagedMcpServer, action: 'update' | 'restart') => {
    setIsSubmitting(true);
    setError(null);
    try {
      await runAction(server.id, action);
    } catch (caught) {
      setError({ id: server.id, message: caught instanceof Error ? caught.message : String(caught) });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <div className="nav-divider" />
      <div className="space-y-1.5 px-2 py-1.5">
        {notices.map((server) => {
          const requestError = error?.id === server.id ? error.message : null;
          if (server.state === 'updating' || server.state === 'restarting') {
            return (
              <UpdateNotice
                key={server.id}
                status="running"
                title={t(`version.mcp.${server.state}`, { name: server.name })}
                details={[server.step]}
              />
            );
          }
          if (server.restartRequired) {
            return (
              <UpdateNotice
                key={server.id}
                status="applied"
                title={t('version.mcp.restartRequired', { name: server.name })}
                details={[requestError]}
                actions={server.actions.includes('restart')
                  ? [{ label: t('version.mcp.restart'), primary: true, disabled: isSubmitting, onClick: () => void submit(server, 'restart') }]
                  : []}
              />
            );
          }
          const hasFailed = server.state === 'failed';
          return (
            <UpdateNotice
              key={server.id}
              status={hasFailed ? 'failed' : 'available'}
              title={t(hasFailed ? 'version.mcp.failed' : 'version.agentSdk.available', { name: `${server.name} ${server.latest}` })}
              details={[requestError ?? server.error, server.actions.includes('update') ? null : server.updateUnavailable]}
              actions={[
                ...(server.actions.includes('update') ? [{
                  label: t(hasFailed ? 'version.agentSdk.retry' : 'version.agentSdk.install'),
                  primary: true,
                  disabled: isSubmitting,
                  onClick: () => void submit(server, 'update'),
                }] : []),
                { label: t('version.agentSdk.skip'), onClick: () => skipVersion(server) },
              ]}
            />
          );
        })}
      </div>
    </>
  );
}
