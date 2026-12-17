import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import type { ClaudeAccount } from '@/shared/types';
import { Button } from '@/shared/ui';

/** 지침을 범위마다 담은 것. 범위는 `all`, `omlx`, `ollama`, 또는 로컬 모델의 계정 id 다. */
type Instructions = Record<string, string>;

/** Rendered by LocalModelsContent to edit what local models read first: shared by all, per server, or per model. */
export default function LocalModelInstructions({ accounts }: { accounts: ClaudeAccount[] }) {
  const { t } = useTranslation('settings');
  const [scope, setScope] = useState('all');
  // 서버에 저장된 글. 아직 읽기 전이면 null 이고 그동안은 고칠 수 없다.
  const [saved, setSaved] = useState<Instructions | null>(null);
  // 고치는 중인 글. 대상을 바꿔 보고 돌아와도 쓰던 글이 남게 범위마다 둔다.
  const [drafts, setDrafts] = useState<Instructions>({});
  const [isSaving, setIsSaving] = useState(false);
  // 저장 결과나 오류 한 줄.
  const [notice, setNotice] = useState<{ key: string; isError: boolean } | null>(null);

  const load = useCallback(async () => {
    const response = await api.providers.localModelInstructions();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    setSaved((await response.json()).data as Instructions);
  }, []);

  // 모델을 새로 연결하거나 끊으면 범위가 달라지므로 다시 읽는다.
  useEffect(() => {
    load().catch((error: unknown) => {
      console.error('Failed to load local model instructions:', error);
      setNotice({ key: 'instructionsFailed', isError: true });
    });
  }, [load, accounts]);

  const activeScope = saved && !(scope in saved) ? 'all' : scope;
  const previous = saved?.[activeScope] ?? '';
  const draft = drafts[activeScope] ?? previous;

  const save = async () => {
    setIsSaving(true);
    setNotice(null);
    try {
      const response = await api.providers.saveLocalModelInstructions({ scope: activeScope, text: draft, previous });
      if (response.status === 409) {
        await load();
        // 쓰던 글은 남긴다. 다시 저장하면 새로 읽은 글을 보고 바꾸는 것이 된다.
        setDrafts((current) => ({ ...current, [activeScope]: draft }));
        setNotice({ key: 'instructionsChanged', isError: true });
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { text } = (await response.json()).data as { text: string };
      setSaved((current) => ({ ...current, [activeScope]: text }));
      setDrafts(({ [activeScope]: _done, ...rest }) => rest);
      setNotice({ key: 'instructionsSaved', isError: false });
    } catch (error) {
      console.error('Failed to save local model instructions:', error);
      setNotice({ key: 'instructionsFailed', isError: true });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div>
        <h4 className="text-sm font-medium text-foreground">{t('agents.localModels.instructions')}</h4>
        <p className="mt-1 text-xs text-muted-foreground">{t('agents.localModels.instructionsDescription')}</p>
      </div>
      <select
        aria-label={t('agents.localModels.instructionsScope')}
        className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
        value={activeScope}
        onChange={(event) => { setScope(event.target.value); setNotice(null); }}
      >
        <option value="all">{t('agents.localModels.scopeAll')}</option>
        <option value="omlx">{t('agents.localModels.scopeServer', { server: 'oMLX' })}</option>
        <option value="ollama">{t('agents.localModels.scopeServer', { server: 'Ollama' })}</option>
        {accounts.map(({ id, local }) => local && (
          <option key={id} value={id}>{`${local.name} (${local.server === 'omlx' ? 'oMLX' : 'Ollama'} · ${local.model})`}</option>
        ))}
      </select>
      <textarea
        aria-label={t('agents.localModels.instructions')}
        className="min-h-36 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        value={draft}
        maxLength={20000}
        disabled={!saved}
        placeholder={t('agents.localModels.instructionsPlaceholder')}
        onChange={(event) => {
          const text = event.target.value;
          setDrafts((current) => ({ ...current, [activeScope]: text }));
          setNotice(null);
        }}
      />
      <div className="flex items-center justify-between gap-3">
        <p
          role={notice?.isError ? 'alert' : 'status'}
          className={`min-w-0 flex-1 text-xs ${notice?.isError ? 'text-destructive' : 'text-muted-foreground'}`}
        >
          {notice && t(`agents.localModels.${notice.key}`)}
        </p>
        <Button
          size="sm"
          aria-label={`${t('agents.localModels.saveName')}: ${t('agents.localModels.instructions')}`}
          onClick={() => void save()}
          disabled={!saved || isSaving || draft.trim() === previous}
        >
          {t('agents.localModels.saveName')}
        </Button>
      </div>
    </div>
  );
}
