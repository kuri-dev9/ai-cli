import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2, Pencil, Unplug } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import LocalModelInstructions from '@/modules/settings/tabs/agents-settings/sections/content/LocalModelInstructions';
import { api } from '@/shared/api';
import { useEnabledProviders } from '@/shared/hooks/useEnabledProviders';
import { announceClaudeAccountsChanged } from '@/shared/sessionEvents';
import type { ClaudeAccount, LocalServerKind } from '@/shared/types';
import { getAgentMark } from '@/shared/utils';
import { Button, Input, LLMProviderLogo, Pill, PillBar } from '@/shared/ui';

type LocalModelOption = { id: string; contextWindow: number | null };

const LOCAL_SERVERS: { kind: LocalServerKind; name: string; baseUrl: string }[] = [
  { kind: 'omlx', name: 'oMLX', baseUrl: 'http://127.0.0.1:8000' },
  { kind: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434' },
];

/** Claude Code 의 기본 지시문과 도구 설명이 들어가려면 필요한 최소 크기. oMLX 도 같은 값으로 막는다. */
const MIN_CONTEXT_WINDOW = 48 * 1024;

const formatContextWindow = (size: number) => `${Math.round(size / 1024)}K`;

/** 응답이 실패면 서버가 준 `code` 를 단 오류를 던진다. */
const readData = async (response: Response): Promise<unknown> => {
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(payload?.error?.message ?? `HTTP ${response.status}`), { code: payload?.error?.code });
  }
  return payload?.data;
};

function LocalModelConnectForm({ onConnected }: { onConnected: () => void }) {
  const { t } = useTranslation('settings');
  const [server, setServer] = useState(LOCAL_SERVERS[0]);
  const [baseUrl, setBaseUrl] = useState(LOCAL_SERVERS[0].baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<LocalModelOption[]>([]);
  const [modelId, setModelId] = useState('');
  // 모델 목록을 찾는 중인지, 고른 모델을 연결하는 중인지. 그동안 단추를 막는다.
  const [busy, setBusy] = useState<'find' | 'connect' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 서버를 바꾼 뒤 늦게 온 앞 서버의 답을 버리기 위한 번호.
  const requestRef = useRef(0);

  const findModels = useCallback(async (target: typeof server, address: string, key: string) => {
    const request = ++requestRef.current;
    setBusy('find');
    setError(null);
    setModels([]);
    setModelId('');
    try {
      const data = await readData(await api.providers.claudeLocalModels({
        server: target.kind, baseUrl: address.trim(), apiKey: key.trim(),
      })) as { models?: LocalModelOption[] } | undefined;
      if (request !== requestRef.current) return;
      const found = data?.models ?? [];
      setModels(found);
      setModelId(found[0]?.id ?? '');
      if (found.length === 0) setError(t('agents.localModels.noModels', { server: target.name }));
    } catch (reason) {
      if (request !== requestRef.current) return;
      console.error('Failed to list local models:', reason);
      const needsKey = (reason as { code?: string }).code === 'LOCAL_ENDPOINT_API_KEY_REQUIRED';
      setError(t(`agents.localModels.${needsKey ? 'keyRequired' : 'unreachable'}`, { server: target.name }));
    } finally {
      if (request === requestRef.current) setBusy(null);
    }
  }, [t]);

  // 기본 주소에 켜져 있으면 아무것도 누르지 않아도 모델이 나온다.
  useEffect(() => {
    void findModels(LOCAL_SERVERS[0], LOCAL_SERVERS[0].baseUrl, '');
  }, [findModels]);

  const selectServer = (next: typeof server) => {
    if (next.kind === server.kind) return;
    setServer(next);
    setBaseUrl(next.baseUrl);
    setApiKey('');
    void findModels(next, next.baseUrl, '');
  };

  const model = models.find((option) => option.id === modelId);
  const isTooSmall = Boolean(model?.contextWindow && model.contextWindow < MIN_CONTEXT_WINDOW);

  const connect = async () => {
    if (!model) return;
    setBusy('connect');
    setError(null);
    try {
      await readData(await api.providers.connectClaudeLocalModel({
        server: server.kind,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        model: model.id,
        contextWindow: model.contextWindow,
      }));
      onConnected();
    } catch (reason) {
      setError(t('agents.localModels.connectFailed', { error: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      setBusy(null);
    }
  };

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    void findModels(server, baseUrl, apiKey);
  };

  // 주소나 키를 고치면 앞서 찾은 목록은 다른 서버의 것이 된다.
  const forgetModels = () => {
    requestRef.current += 1;
    setBusy(null);
    setModels([]);
    setModelId('');
    setError(null);
  };

  return (
    <div className="space-y-4 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="text-sm font-medium text-foreground">{t('agents.localModels.add')}</h4>
        <PillBar>
          {LOCAL_SERVERS.map((option) => (
            <Pill key={option.kind} isActive={option.kind === server.kind} onClick={() => selectServer(option)} className="py-1">
              {option.name}
            </Pill>
          ))}
        </PillBar>
      </div>

      <form onSubmit={submitSearch} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs text-muted-foreground">
            <span>{t('agents.localModels.address')}</span>
            <Input
              value={baseUrl}
              placeholder={server.baseUrl}
              onChange={(event) => { setBaseUrl(event.target.value); forgetModels(); }}
            />
          </label>
          <label className="space-y-1 text-xs text-muted-foreground">
            <span>{t('agents.localModels.apiKey')}</span>
            <Input
              type="password"
              autoComplete="off"
              value={apiKey}
              placeholder={t('agents.localModels.apiKeyPlaceholder')}
              onChange={(event) => { setApiKey(event.target.value); forgetModels(); }}
            />
          </label>
        </div>
        <Button type="submit" variant="outline" size="sm" disabled={busy !== null}>
          {busy === 'find' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
          {t('agents.localModels.find')}
        </Button>
      </form>

      {error && <p role="alert" className="text-xs text-amber-600 dark:text-amber-500">{error}</p>}

      {models.length > 0 && (
        <div className="space-y-2 border-t border-border/60 pt-4">
          <label className="block space-y-1 text-xs text-muted-foreground">
            <span>{t('agents.localModels.model')}</span>
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
            >
              {models.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.contextWindow ? `${option.id} (${formatContextWindow(option.contextWindow)})` : option.id}
                </option>
              ))}
            </select>
          </label>
          {isTooSmall && model?.contextWindow && (
            <p className="text-xs text-amber-600 dark:text-amber-500">
              {t('agents.localModels.tooSmall', { size: formatContextWindow(model.contextWindow), server: server.name })}
            </p>
          )}
          {server.kind === 'ollama' && (
            <p className="text-xs text-muted-foreground">{t('agents.localModels.ollamaHint')}</p>
          )}
          <Button size="sm" onClick={() => void connect()} disabled={busy !== null || !model || isTooSmall}>
            {busy === 'connect' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            {t('agents.localModels.connect')}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Rendered by AgentsSettingsTab for the "local" tab to connect models served from this computer and list the connected ones. */
export default function LocalModelsContent() {
  const { t } = useTranslation('settings');
  const isClaudeEnabled = useEnabledProviders().includes('claude');
  // 계정 가운데 로컬 모델에 연결된 것만. 아직 읽기 전이면 null.
  const [accounts, setAccounts] = useState<ClaudeAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 끊기를 한 번 눌러 확인을 기다리는 계정. 대화가 목록에서 빠지므로 바로 끊지 않는다.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  // 이름을 고치는 중인 계정과 쓰던 글. 한 번에 하나만 고친다.
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await readData(await api.providers.claudeAccounts());
      setAccounts((Array.isArray(data) ? data as ClaudeAccount[] : []).filter((account) => account.local));
      setError(null);
    } catch (reason) {
      console.error('Failed to load local models:', reason);
      setError(t('agents.localModels.loadFailed'));
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const refresh = () => {
    announceClaudeAccountsChanged();
    void load();
  };

  const disconnect = async (id: string) => {
    setConfirmingId(null);
    try {
      await readData(await api.providers.removeClaudeAccount(id));
      refresh();
    } catch (reason) {
      console.error('Failed to disconnect the local model:', reason);
      setError(t('agents.localModels.removeFailed'));
    }
  };

  const rename = async (event: FormEvent, { id, local }: ClaudeAccount) => {
    event.preventDefault();
    if (!renaming || !local) return;
    // 처음 연결할 때 붙는 이름으로 되돌리면 서버가 다시 모델 이름을 줄여 보여준다.
    const defaultLabel = `${LOCAL_SERVERS.find((server) => server.kind === local.server)?.name} · ${local.model}`;
    try {
      await readData(await api.providers.updateClaudeAccount(id, { label: renaming.draft.trim() || defaultLabel }));
      setRenaming(null);
      refresh();
    } catch (reason) {
      console.error('Failed to rename the local model:', reason);
      setError(t('agents.localModels.renameFailed'));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <LLMProviderLogo provider="local" className="mt-0.5 h-6 w-6 shrink-0" />
        <div className="min-w-0">
          <h3 className="text-lg font-medium text-foreground">{t('agents.localModels.title')}</h3>
          <p className="text-sm text-muted-foreground">{t('agents.localModels.description')}</p>
          {!isClaudeEnabled && (
            <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-500">{t('agents.localModels.claudeHidden')}</p>
          )}
        </div>
      </div>

      <div className="space-y-2 rounded-lg border border-border p-4">
        <h4 className="text-sm font-medium text-foreground">{t('agents.localModels.connected')}</h4>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {accounts?.length === 0 && (
          <p className="text-xs text-muted-foreground">{t('agents.localModels.empty')}</p>
        )}
        {accounts?.map((account) => {
          const { id, local } = account;
          return local && (
          <div key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border border-border px-3 py-2">
            <LLMProviderLogo provider={getAgentMark('claude', local)} className="h-5 w-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{local.name}</p>
              <p className="truncate text-xs text-muted-foreground">{local.model}</p>
              <p className="truncate text-xs text-muted-foreground">
                {[
                  LOCAL_SERVERS.find((server) => server.kind === local.server)?.name,
                  local.baseUrl,
                  local.contextWindow && formatContextWindow(local.contextWindow),
                ].filter(Boolean).join(' · ')}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setRenaming(renaming?.id === id ? null : { id, draft: local.name })}
              aria-label={`${t('agents.localModels.rename')}: ${local.model}`}
              title={t('agents.localModels.rename')}
            >
              <Pencil className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmingId(id)}
              aria-label={`${t('agents.localModels.remove')}: ${local.model}`}
              title={t('agents.localModels.remove')}
            >
              <Unplug className="h-4 w-4" />
            </Button>
            {renaming?.id === id && (
              <form onSubmit={(event) => void rename(event, account)} className="w-full space-y-1 border-t border-border/60 pt-2">
                <div className="flex gap-2">
                  <Input
                    autoFocus
                    value={renaming.draft}
                    maxLength={40}
                    onChange={(event) => setRenaming({ id, draft: event.target.value })}
                    aria-label={t('agents.localModels.name')}
                    className="h-8 min-w-0 flex-1 text-sm"
                  />
                  <Button type="button" variant="ghost" size="sm" onClick={() => setRenaming(null)}>{t('agents.localModels.cancel')}</Button>
                  <Button type="submit" variant="outline" size="sm">{t('agents.localModels.saveName')}</Button>
                </div>
                <p className="text-xs text-muted-foreground">{t('agents.localModels.nameHint')}</p>
              </form>
            )}
            {confirmingId === id && (
              <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                <p className="min-w-0 flex-1 basis-52 text-xs text-muted-foreground">{t('agents.localModels.removeConfirm')}</p>
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setConfirmingId(null)}>{t('agents.localModels.cancel')}</Button>
                  <Button variant="outline" size="sm" onClick={() => void disconnect(id)}>{t('agents.localModels.remove')}</Button>
                </div>
              </div>
            )}
          </div>
          );
        })}
      </div>

      {accounts && accounts.length > 0 && <LocalModelInstructions accounts={accounts} />}

      <LocalModelConnectForm onConnected={refresh} />
    </div>
  );
}
