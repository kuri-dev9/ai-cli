import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { FileText, Loader2, Pencil, Unplug } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import LocalModelInstructions from '@/modules/settings/tabs/agents-settings/sections/content/LocalModelInstructions';
import { api } from '@/shared/api';
import { useEnabledProviders } from '@/shared/hooks/useEnabledProviders';
import { announceClaudeAccountsChanged } from '@/shared/sessionEvents';
import type { ClaudeAccount, LocalModelCategory, LocalServerKind } from '@/shared/types';
import { getAgentMark } from '@/shared/utils';
import { Button, Input, LLMProviderLogo } from '@/shared/ui';

type LocalModelOption = { id: string; contextWindow: number | null };

type LocalServer = { kind: LocalServerKind; name: string; baseUrl: string };

const LOCAL_SERVERS: LocalServer[] = [
  { kind: 'omlx', name: 'oMLX', baseUrl: 'http://127.0.0.1:8000' },
  { kind: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434' },
  { kind: 'llamacpp', name: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080' },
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

const serverName = (kind: LocalServerKind) => LOCAL_SERVERS.find((server) => server.kind === kind)?.name ?? kind;

/** Finds the models one local server offers and connects the picked one. Remounted per server, so a switch starts clean. */
function LocalModelConnectForm({ server, onConnected }: { server: LocalServer; onConnected: () => void }) {
  const { t } = useTranslation('settings');
  const [baseUrl, setBaseUrl] = useState(server.baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<LocalModelOption[]>([]);
  const [modelId, setModelId] = useState('');
  // 직접 넣은 컨텍스트 크기(K). llama.cpp 는 서버가 크기를 알려 주지 않을 수 있어 고칠 수 있게 둔다.
  const [contextK, setContextK] = useState('');
  // 모델 목록을 찾는 중인지, 고른 모델을 연결하는 중인지. 그동안 단추를 막는다.
  const [busy, setBusy] = useState<'find' | 'connect' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 서버를 바꾼 뒤 늦게 온 앞 서버의 답을 버리기 위한 번호.
  const requestRef = useRef(0);

  const findModels = useCallback(async (target: LocalServer, address: string, key: string) => {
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
      setContextK(found[0]?.contextWindow ? String(Math.round(found[0].contextWindow / 1024)) : '');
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
    void findModels(server, server.baseUrl, '');
  }, [findModels, server]);

  const model = models.find((option) => option.id === modelId);
  const canEditContext = server.kind === 'llamacpp';
  const typedContext = Number.parseInt(contextK, 10);
  const contextWindow = canEditContext
    ? (Number.isInteger(typedContext) && typedContext > 0 ? typedContext * 1024 : null)
    : model?.contextWindow ?? null;
  const isTooSmall = Boolean(contextWindow && contextWindow < MIN_CONTEXT_WINDOW);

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
        contextWindow,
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
      <div>
        <h4 className="text-sm font-medium text-foreground">{t('agents.localModels.add')}</h4>
        <p className="mt-1 text-xs text-muted-foreground">{t('agents.localModels.serverDescription', { server: server.name })}</p>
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
              onChange={(event) => {
                setModelId(event.target.value);
                const picked = models.find((option) => option.id === event.target.value);
                setContextK(picked?.contextWindow ? String(Math.round(picked.contextWindow / 1024)) : '');
              }}
            >
              {models.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.contextWindow ? `${option.id} (${formatContextWindow(option.contextWindow)})` : option.id}
                </option>
              ))}
            </select>
          </label>
          {canEditContext && (
            <label className="block space-y-1 text-xs text-muted-foreground">
              <span>{t('agents.localModels.contextSize')}</span>
              <Input
                inputMode="numeric"
                value={contextK}
                placeholder="64"
                onChange={(event) => setContextK(event.target.value.replace(/\D/g, ''))}
                className="h-9 w-32"
              />
            </label>
          )}
          {isTooSmall && contextWindow && (
            <p className="text-xs text-amber-600 dark:text-amber-500">
              {t('agents.localModels.tooSmall', { size: formatContextWindow(contextWindow), server: server.name })}
            </p>
          )}
          {server.kind === 'ollama' && (
            <p className="text-xs text-muted-foreground">{t('agents.localModels.ollamaHint')}</p>
          )}
          {canEditContext && (
            <p className="text-xs text-muted-foreground">{t('agents.localModels.llamacppHint')}</p>
          )}
          <Button
            size="sm"
            onClick={() => void connect()}
            disabled={busy !== null || !model || isTooSmall || (canEditContext && !contextWindow)}
          >
            {busy === 'connect' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            {t('agents.localModels.connect')}
          </Button>
        </div>
      )}
    </div>
  );
}

type LocalModelRowProps = {
  account: ClaudeAccount & { local: NonNullable<ClaudeAccount['local']> };
  onChanged: () => void;
  onError: (message: string) => void;
};

/** One connected local model: its name, server and size, with rename, its own instructions and disconnect. */
function LocalModelRow({ account, onChanged, onError }: LocalModelRowProps) {
  const { t } = useTranslation('settings');
  const { id, local } = account;
  // 펼쳐 둔 아래 칸. 한 번에 하나만 연다. 끊기는 대화가 목록에서 빠지므로 한 번 더 묻는다.
  const [open, setOpen] = useState<'rename' | 'instructions' | 'disconnect' | null>(null);
  // 고치는 중인 이름.
  const [draft, setDraft] = useState(local.name);
  const toggle = (next: NonNullable<typeof open>) => {
    setOpen((current) => (current === next ? null : next));
    setDraft(local.name);
  };

  const rename = async (event: FormEvent) => {
    event.preventDefault();
    // 처음 연결할 때 붙는 이름으로 되돌리면 서버가 다시 모델 이름을 줄여 보여준다.
    const defaultLabel = `${serverName(local.server)} · ${local.model}`;
    try {
      await readData(await api.providers.updateClaudeAccount(id, { label: draft.trim() || defaultLabel }));
      setOpen(null);
      onChanged();
    } catch (reason) {
      console.error('Failed to rename the local model:', reason);
      onError(t('agents.localModels.renameFailed'));
    }
  };

  const disconnect = async () => {
    setOpen(null);
    try {
      await readData(await api.providers.removeClaudeAccount(id));
      onChanged();
    } catch (reason) {
      console.error('Failed to disconnect the local model:', reason);
      onError(t('agents.localModels.removeFailed'));
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border border-border px-3 py-2">
      <LLMProviderLogo provider={getAgentMark('claude', local)} className="h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">{local.name}</p>
        <p className="truncate text-xs text-muted-foreground">{local.model}</p>
        <p className="truncate text-xs text-muted-foreground">
          {[
            serverName(local.server),
            local.baseUrl,
            local.contextWindow && formatContextWindow(local.contextWindow),
          ].filter(Boolean).join(' · ')}
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => toggle('instructions')}
        aria-expanded={open === 'instructions'}
        aria-label={`${t('agents.localModels.modelInstructions')}: ${local.model}`}
        title={t('agents.localModels.modelInstructions')}
      >
        <FileText className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => toggle('rename')}
        aria-label={`${t('agents.localModels.rename')}: ${local.model}`}
        title={t('agents.localModels.rename')}
      >
        <Pencil className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => toggle('disconnect')}
        aria-label={`${t('agents.localModels.remove')}: ${local.model}`}
        title={t('agents.localModels.remove')}
      >
        <Unplug className="h-4 w-4" />
      </Button>
      {open === 'instructions' && (
        <div className="w-full border-t border-border/60 pt-2">
          <LocalModelInstructions
            scope={id}
            title={t('agents.localModels.modelInstructions')}
            description={t('agents.localModels.modelInstructionsDescription')}
          />
        </div>
      )}
      {open === 'rename' && (
        <form onSubmit={(event) => void rename(event)} className="w-full space-y-1 border-t border-border/60 pt-2">
          <div className="flex gap-2">
            <Input
              autoFocus
              value={draft}
              maxLength={40}
              onChange={(event) => setDraft(event.target.value)}
              aria-label={t('agents.localModels.name')}
              className="h-8 min-w-0 flex-1 text-sm"
            />
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(null)}>{t('agents.localModels.cancel')}</Button>
            <Button type="submit" variant="outline" size="sm">{t('agents.localModels.saveName')}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('agents.localModels.nameHint')}</p>
        </form>
      )}
      {open === 'disconnect' && (
        <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
          <p className="min-w-0 flex-1 basis-52 text-xs text-muted-foreground">{t('agents.localModels.removeConfirm')}</p>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setOpen(null)}>{t('agents.localModels.cancel')}</Button>
            <Button variant="outline" size="sm" onClick={() => void disconnect()}>{t('agents.localModels.remove')}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Rendered by AgentsSettingsTab for the "local" agent, one tab at a time: the connected models,
 * a tab per server to connect and tune that server's models, and the instructions every model reads.
 */
export default function LocalModelsContent({ category }: { category: LocalModelCategory }) {
  const { t } = useTranslation('settings');
  const isClaudeEnabled = useEnabledProviders().includes('claude');
  // 계정 가운데 로컬 모델에 연결된 것만. 아직 읽기 전이면 null.
  const [accounts, setAccounts] = useState<LocalModelRowProps['account'][] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await readData(await api.providers.claudeAccounts());
      setAccounts((Array.isArray(data) ? data as ClaudeAccount[] : [])
        .filter((account): account is LocalModelRowProps['account'] => Boolean(account.local)));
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

  const server = LOCAL_SERVERS.find(({ kind }) => kind === category);
  const shown = server ? accounts?.filter(({ local }) => local.server === server.kind) : accounts;

  const modelList = (
    <div className="space-y-2 rounded-lg border border-border p-4">
      <h4 className="text-sm font-medium text-foreground">
        {server ? t('agents.localModels.serverModels', { server: server.name }) : t('agents.localModels.connected')}
      </h4>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {shown?.length === 0 && (
        <p className="text-xs text-muted-foreground">
          {server ? t('agents.localModels.empty') : t('agents.localModels.emptyHint')}
        </p>
      )}
      {shown?.map((account) => (
        <LocalModelRow key={account.id} account={account} onChanged={refresh} onError={setError} />
      ))}
    </div>
  );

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

      {category === 'models' && modelList}

      {server && (
        <>
          <LocalModelConnectForm key={server.kind} server={server} onConnected={refresh} />
          {modelList}
          <div className="rounded-lg border border-border p-4">
            <LocalModelInstructions
              key={server.kind}
              scope={server.kind}
              title={t('agents.localModels.serverInstructions', { server: server.name })}
              description={t('agents.localModels.serverInstructionsDescription', { server: server.name })}
            />
          </div>
        </>
      )}

      {category === 'instructions' && (
        <div className="rounded-lg border border-border p-4">
          <LocalModelInstructions
            scope="all"
            title={t('agents.localModels.instructions')}
            description={t('agents.localModels.instructionsDescription')}
          />
        </div>
      )}
    </div>
  );
}
