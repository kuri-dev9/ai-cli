import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { Button } from '@/shared/ui';

/** 지침을 범위마다 담은 것. 범위는 `all`, 서버 종류(`omlx`·`ollama`·`llamacpp`), 또는 로컬 모델의 계정 id 다. */
type Instructions = Record<string, string>;

type LocalModelInstructionsProps = {
  /** `all`, a server kind, or a local model's account id. */
  scope: string;
  title: string;
  description: string;
};

/** Rendered by LocalModelsContent to edit what local models read first, for one scope: all of them, one server's, or one model's. */
export default function LocalModelInstructions({ scope, title, description }: LocalModelInstructionsProps) {
  const { t } = useTranslation('settings');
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

  useEffect(() => {
    load().catch((error: unknown) => {
      console.error('Failed to load local model instructions:', error);
      setNotice({ key: 'instructionsFailed', isError: true });
    });
  }, [load]);

  const activeScope = scope;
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
    <div className="space-y-3">
      <div>
        <h4 className="text-sm font-medium text-foreground">{title}</h4>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      <textarea
        aria-label={title}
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
          aria-label={`${t('agents.localModels.saveName')}: ${title}`}
          onClick={() => void save()}
          disabled={!saved || isSaving || draft.trim() === previous}
        >
          {t('agents.localModels.saveName')}
        </Button>
      </div>
    </div>
  );
}
