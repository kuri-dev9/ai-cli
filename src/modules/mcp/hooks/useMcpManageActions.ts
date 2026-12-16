import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useManagedMcpServers } from '@/shared/hooks/useManagedMcpServers';
import type { ManagedMcpServer } from '@/shared/types';

/** 카드 하나의 관리 상태. 오른쪽 아이콘과 아래 글이 함께 본다. */
export type McpManageState = {
  server: ManagedMcpServer;
  isBusy: boolean;
  /** 요청이 거절된 이유나 서버가 알린 실패 이유. */
  error?: string;
  submit: (action: 'update' | 'restart') => Promise<void>;
};

/** McpServers 가 주소(origin)로 관리 규격을 지원하는 서버를 찾아 업데이트·재시작한다. */
export function useMcpManageActions(): (id: string | null) => McpManageState | undefined {
  const { t } = useTranslation('settings');
  const { servers, runAction } = useManagedMcpServers();
  // 요청을 보내고 서버 상태가 바뀌어 돌아오기까지 또 누르지 못하게 한다.
  const [submitting, setSubmitting] = useState<Record<string, boolean>>({});
  // 요청 자체가 거절된 이유. 서버 상태에는 남지 않는다.
  const [requestErrors, setRequestErrors] = useState<Record<string, string | undefined>>({});

  const submit = useCallback(async (server: ManagedMcpServer, action: 'update' | 'restart') => {
    const { id, name } = server;
    if (action === 'restart' && !window.confirm(t('mcpManage.confirmRestart', { name }))) return;
    setSubmitting((previous) => ({ ...previous, [id]: true }));
    setRequestErrors((previous) => ({ ...previous, [id]: undefined }));
    try {
      await runAction(id, action);
    } catch (caught) {
      setRequestErrors((previous) => ({ ...previous, [id]: caught instanceof Error ? caught.message : String(caught) }));
    } finally {
      setSubmitting((previous) => ({ ...previous, [id]: false }));
    }
  }, [runAction, t]);

  return (id) => {
    const server = servers.find((candidate) => candidate.id === id);
    if (!server) return undefined;
    return {
      server,
      isBusy: Boolean(submitting[server.id]) || server.state === 'updating' || server.state === 'restarting',
      error: requestErrors[server.id] ?? server.error,
      submit: (action) => submit(server, action),
    };
  };
}
