import { useMemo, useState } from 'react';
import { Check, ChevronRight, FolderOpen, Loader2, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useSkillLibrary } from '@/modules/skills/hooks/useSkillLibrary';
import SkillEditorDialog from '@/modules/skills/modals/SkillEditorDialog';
import { api } from '@/shared/api';
import type { LibrarySkill, SkillCli } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle, Input, Switch } from '@/shared/ui';
import { cn } from '@/shared/utils';

const PROVIDER_LABELS: Record<SkillCli, string> = { claude: 'Claude', codex: 'Codex' };
const PROVIDERS: SkillCli[] = ['claude', 'codex'];

/** Rendered by the settings module's "skills" tab: every Claude and Codex skill in one list, with switches, editing and deletion. */
export default function SkillLibrary() {
  const { t } = useTranslation('settings');
  const { listing, isLoading, loadError, refresh, isEnabled, setEnabled, read, update, create, remove, setEverywhere } = useSkillLibrary();
  // 이름·설명으로 거르는 검색어.
  const [search, setSearch] = useState('');
  // 열린 편집 창. 'new' 는 새로 만들기, 스킬이면 그것을 고친다.
  const [editing, setEditing] = useState<LibrarySkill | 'new' | null>(null);
  // 지울지 묻고 있는 스킬.
  const [deleting, setDeleting] = useState<LibrarySkill | null>(null);
  // 딸려 온 스킬은 많고 고칠 수 없어 접어 둔다.
  const [showBundled, setShowBundled] = useState(false);
  // 지우기·위치 바꾸기가 끝날 때까지 같은 단추를 막는다.
  const [busy, setBusy] = useState(false);
  // 마지막 작업이 실패한 이유.
  const [actionError, setActionError] = useState<string | null>(null);

  const { own, bundled } = useMemo(() => {
    const words = search.trim().toLocaleLowerCase();
    const matches = (listing?.skills ?? []).filter((skill) => (
      !words || `${skill.name} ${skill.description} ${skill.folder ?? ''}`.toLocaleLowerCase().includes(words)
    ));
    return {
      own: matches.filter((skill) => skill.origin !== 'bundled'),
      bundled: matches.filter((skill) => skill.origin === 'bundled'),
    };
  }, [listing, search]);

  const runAction = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const openFolder = (skill: LibrarySkill) => runAction(async () => {
    const response = await api.revealInFileManager(skill.path ?? skill.id);
    if (!response.ok) throw new Error(t('skillLibrary.openFolderFailed', { path: skill.path }));
  });

  const iconButtonClassName = 'rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50';

  const renderSkill = (skill: LibrarySkill) => {
    const enabled = isEnabled(skill);
    const canPlace = skill.editable && PROVIDERS.some((provider) => skill.everywhere[provider] !== 'source');
    return (
      <li key={skill.id} data-skill={skill.id} className="flex items-start gap-3 px-4 py-3">
        <div className={cn('min-w-0 flex-1 space-y-1', !enabled && 'opacity-50')}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="break-all font-mono text-sm font-semibold text-foreground">{skill.name}</span>
            <span className="text-xs text-muted-foreground">{skill.providers.map((provider) => PROVIDER_LABELS[provider]).join(' · ')}</span>
            {skill.folder && (
              <span title={skill.folder} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {skill.folder.split('/').at(-1)}
              </span>
            )}
          </div>
          <p title={skill.description} className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {skill.description || t('skillLibrary.noDescription')}
          </p>
          {canPlace && (
            <div className="space-y-1 pt-1 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-1.5">
                <span>{t('skillLibrary.useEverywhere')}</span>
                {PROVIDERS.map((provider) => {
                  const placed = Boolean(skill.everywhere[provider]);
                  const StateIcon = placed ? Check : X;
                  return (
                    <button
                      key={provider}
                      type="button"
                      aria-pressed={placed}
                      aria-label={`${t('skillLibrary.useEverywhere')} ${PROVIDER_LABELS[provider]}`}
                      disabled={busy || skill.everywhere[provider] === 'source'}
                      onClick={() => void runAction(() => setEverywhere(skill, provider, !placed))}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition-colors disabled:cursor-default',
                        placed
                          ? 'border-primary bg-primary font-medium text-primary-foreground'
                          : 'border-dashed border-border bg-transparent hover:bg-accent',
                      )}
                    >
                      <StateIcon className="h-3 w-3" aria-hidden="true" />
                      {PROVIDER_LABELS[provider]} {t(placed ? 'skillLibrary.on' : 'skillLibrary.off')}
                    </button>
                  );
                })}
              </div>
              {skill.folder && PROVIDERS.some((provider) => !skill.everywhere[provider]) && (
                <p>{t('skillLibrary.folderOnly', { folder: skill.folder.split('/').at(-1) })}</p>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-shrink-0 items-center gap-0.5">
          {skill.editable && (
            <>
              <button type="button" title={t('skillLibrary.edit')} aria-label={`${t('skillLibrary.edit')} ${skill.name}`} onClick={() => setEditing(skill)} className={iconButtonClassName}>
                <Pencil className="h-4 w-4" />
              </button>
              <button type="button" title={t('skillLibrary.openFolder')} aria-label={`${t('skillLibrary.openFolder')} ${skill.name}`} onClick={() => void openFolder(skill)} className={iconButtonClassName}>
                <FolderOpen className="h-4 w-4" />
              </button>
              <button type="button" title={t('skillLibrary.delete')} aria-label={`${t('skillLibrary.delete')} ${skill.name}`} onClick={() => setDeleting(skill)} className={cn(iconButtonClassName, 'hover:text-red-600 dark:hover:text-red-400')}>
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
          {/* 이 스위치는 스킬 자체를 켜고 끈다. 왼쪽의 "모든 프로젝트에서 쓰기"와 헷갈리지 않게 이름을 붙인다. */}
          <span className="ml-2 flex flex-col items-center gap-0.5 text-[11px] text-muted-foreground">
            <Switch checked={enabled} onChange={(value) => setEnabled(skill, value)} ariaLabel={t('skillLibrary.useSkill', { name: skill.name })} />
            <span aria-hidden="true">{t('skillLibrary.power')}</span>
          </span>
        </div>
      </li>
    );
  };

  const listClassName = 'divide-y divide-border overflow-hidden rounded-xl border border-border bg-card';
  // 검색 중에는 접어 둔 쪽에만 결과가 있어도 보이게 편다.
  const bundledOpen = showBundled || Boolean(search.trim());

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h3 className="text-lg font-medium text-foreground">{t('skillLibrary.title')}</h3>
        <p className="text-sm text-muted-foreground">{t('skillLibrary.description')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('skillLibrary.search')} aria-label={t('skillLibrary.search')} className="h-9 pl-9" />
        </div>
        <Button type="button" size="sm" onClick={() => setEditing('new')}>
          <Plus className="h-4 w-4" />{t('skillLibrary.add')}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={isLoading} onClick={() => void refresh()} aria-label={t('skillLibrary.refresh')} title={t('skillLibrary.refresh')}>
          <RefreshCw className={cn('h-4 w-4', isLoading && 'animate-spin')} />
        </Button>
      </div>

      {(loadError || actionError) && (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{loadError || actionError}</div>
      )}

      {!listing && isLoading && <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />}

      {listing && (
        <>
          <section className="space-y-2">
            <h4 className="text-sm font-medium text-foreground">{t('skillLibrary.own')}</h4>
            {own.length > 0
              ? <ul className={listClassName}>{own.map(renderSkill)}</ul>
              : <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{search.trim() ? t('skillLibrary.noMatch') : t('skillLibrary.ownEmpty')}</p>}
          </section>

          <section className="space-y-2">
            <button type="button" aria-expanded={bundledOpen} onClick={() => setShowBundled((open) => !open)} className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <ChevronRight className={cn('h-4 w-4 text-muted-foreground transition-transform', bundledOpen && 'rotate-90')} />
              {t('skillLibrary.bundled')}
            </button>
            {bundledOpen && (
              <>
                <p className="text-xs text-muted-foreground">{t('skillLibrary.bundledHint')}</p>
                {listing.unavailable.length > 0 && (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    {t('skillLibrary.unavailable', { names: listing.unavailable.map((provider) => PROVIDER_LABELS[provider]).join(', ') })}
                  </p>
                )}
                {bundled.length > 0 && <ul className={listClassName}>{bundled.map(renderSkill)}</ul>}
              </>
            )}
          </section>
          <p className="text-xs text-muted-foreground">{t('skillLibrary.note')}</p>
        </>
      )}

      {editing && listing && (
        <SkillEditorDialog
          skill={editing === 'new' ? null : editing}
          folders={listing.folders}
          onRead={read}
          onUpdate={update}
          onCreate={create}
          onClose={() => setEditing(null)}
        />
      )}

      <Dialog open={Boolean(deleting)} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <DialogContent wrapperClassName="z-[10000]" className="w-[calc(100vw-2rem)] max-w-md space-y-4 p-5">
          <DialogTitle className="not-sr-only text-base font-semibold">{t('skillLibrary.deleteTitle', { name: deleting?.name })}</DialogTitle>
          <p className="text-sm text-muted-foreground">{t('skillLibrary.deleteDescription')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setDeleting(null)}>{t('common:buttons.cancel')}</Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => {
                const target = deleting;
                if (target) void runAction(() => remove(target)).then(() => setDeleting(null));
              }}
            >
              {t('common:buttons.delete')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
