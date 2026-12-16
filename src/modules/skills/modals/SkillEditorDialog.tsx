import { useEffect, useRef, useState } from 'react';
import { FileUp, FolderUp, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { buildQueuedSkillFolders, readQueuedSkillEntries } from '@/modules/skills/utils/skillUpload';
import type { QueuedSkillFile } from '@/modules/skills/utils/skillUpload';
import type { LibrarySkill, ProviderSkillCreateEntryPayload, SkillCli, SkillContent } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';

const PROVIDERS: Array<{ id: SkillCli; label: string }> = [{ id: 'claude', label: 'Claude' }, { id: 'codex', label: 'Codex' }];

const EMPTY: SkillContent = { name: '', description: '', body: '', files: [] };

type SkillEditorDialogProps = {
  /** 고칠 스킬. 없으면 새로 만든다. */
  skill: LibrarySkill | null;
  /** 새로 만들 때 고를 수 있는 폴더. */
  folders: string[];
  onRead: (skill: LibrarySkill) => Promise<SkillContent>;
  onUpdate: (skill: LibrarySkill, changes: Pick<SkillContent, 'name' | 'description' | 'body'>) => Promise<void>;
  onCreate: (input: { entries: ProviderSkillCreateEntryPayload[]; providers: SkillCli[]; folder?: string }) => Promise<void>;
  onClose: () => void;
};

/** Rendered by SkillLibrary to write a new skill, import one from files, or edit an existing one. */
export default function SkillEditorDialog({ skill, folders, onRead, onUpdate, onCreate, onClose }: SkillEditorDialogProps) {
  const { t } = useTranslation('settings');
  // 입력 중인 이름·설명·내용. 고칠 때는 파일을 읽어 올 때까지 null 이라 빈 칸을 저장할 수 없다.
  const [draft, setDraft] = useState<SkillContent | null>(skill ? null : EMPTY);
  // 직접 쓰는 대신 올리려고 고른 파일이나 폴더. 있으면 입력 칸 대신 이 목록을 보인다.
  const [queued, setQueued] = useState<QueuedSkillFile[]>([]);
  // 새 스킬을 둘 폴더. 빈 글이면 모든 프로젝트에서 쓴다.
  const [folder, setFolder] = useState('');
  // 새 스킬을 쓸 AI.
  const [providers, setProviders] = useState<SkillCli[]>(['claude', 'codex']);
  // 저장하지 못한 이유.
  const [error, setError] = useState<string | null>(null);
  // 저장하는 동안 두 번 누르지 못하게 한다.
  const [isSaving, setIsSaving] = useState(false);
  // 쓰던 글이 있는지. 바깥을 잘못 눌러 잃지 않도록, 있으면 닫기·취소 단추로만 닫는다.
  const [hasEdits, setHasEdits] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!skill) {
      folderInputRef.current?.setAttribute('webkitdirectory', '');
      return undefined;
    }
    let cancelled = false;
    onRead(skill).then(
      (content) => { if (!cancelled) setDraft(content); },
      (reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); },
    );
    return () => { cancelled = true; };
  }, [onRead, skill]);

  const isImporting = queued.length > 0;
  const canSave = !isSaving && (
    isImporting || Boolean(draft?.name.trim() && draft.description.trim())
  ) && (Boolean(skill) || providers.length > 0);

  const editDraft = (changes: Partial<SkillContent>) => {
    setHasEdits(true);
    setDraft((previous) => (previous ? { ...previous, ...changes } : previous));
  };

  const run = async (action: () => Promise<void> | void) => {
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const pickFiles = (files: File[], isFolder: boolean) => {
    if (files.length === 0) return;
    void run(() => {
      setQueued(isFolder ? buildQueuedSkillFolders(files, t) : files.map((file) => ({
        id: `${file.name}:${file.lastModified}`,
        name: file.name,
        size: file.size,
        kind: 'markdown',
        skillFile: file,
        files: [{ file, relativePath: 'SKILL.md' }],
      })));
    });
  };

  const save = async () => {
    if (!canSave) return;
    setIsSaving(true);
    await run(async () => {
      if (skill && draft) {
        await onUpdate(skill, draft);
      } else {
        const entries = isImporting ? await readQueuedSkillEntries(queued) : [{
          // JSON 문자열은 올바른 YAML 이라 따옴표나 콜론이 든 설명도 그대로 전해진다.
          content: `---\nname: ${JSON.stringify(draft!.name.trim())}\ndescription: ${JSON.stringify(draft!.description.trim())}\n---\n\n${draft!.body}`,
        }];
        await onCreate({ entries, providers, folder: folder || undefined });
      }
      onClose();
    });
    setIsSaving(false);
  };

  const fieldClassName = 'w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary';
  const title = skill ? t('skillLibrary.editor.editTitle', { name: skill.name }) : t('skillLibrary.editor.createTitle');

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !isSaving && !hasEdits) onClose(); }}>
      <DialogContent
        wrapperClassName="z-[10000]"
        className="flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-3xl flex-col overflow-hidden p-0"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <DialogTitle className="not-sr-only truncate text-base font-semibold">{title}</DialogTitle>
          <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0" aria-label={t('skillLibrary.editor.close')} onClick={onClose} disabled={isSaving}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {!skill && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
              <span className="min-w-0 flex-1">{t('skillLibrary.editor.importHint')}</span>
              <input ref={fileInputRef} type="file" accept=".md,text/markdown" multiple className="hidden" onChange={(event) => { pickFiles(Array.from(event.target.files ?? []), false); event.target.value = ''; }} />
              <input ref={folderInputRef} type="file" multiple className="hidden" onChange={(event) => { pickFiles(Array.from(event.target.files ?? []), true); event.target.value = ''; }} />
              <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                <FileUp className="h-4 w-4" />{t('skillLibrary.editor.chooseFiles')}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => folderInputRef.current?.click()}>
                <FolderUp className="h-4 w-4" />{t('skillLibrary.editor.chooseFolder')}
              </Button>
            </div>
          )}

          {isImporting && (
            <ul className="space-y-1">
              {queued.map((file) => (
                <li key={file.id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm">
                  <span className="min-w-0 flex-1 truncate font-mono">{file.name}</span>
                  <button
                    type="button"
                    aria-label={t('skillLibrary.editor.removeFile', { name: file.name })}
                    onClick={() => setQueued((previous) => previous.filter((item) => item.id !== file.id))}
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!isImporting && !draft && !error && <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />}

          {!isImporting && draft && (
            <>
              <label className="block space-y-1">
                <span className="text-sm font-medium">{t('skillLibrary.editor.name')}</span>
                <Input value={draft.name} onChange={(event) => editDraft({ name: event.target.value })} placeholder="my-skill" maxLength={64} className="font-mono" />
                <span className="block text-xs text-muted-foreground">{t('skillLibrary.editor.nameHint')}</span>
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-medium">{t('skillLibrary.editor.description')}</span>
                <textarea value={draft.description} onChange={(event) => editDraft({ description: event.target.value })} rows={3} className={fieldClassName} />
                <span className="block text-xs text-muted-foreground">{t('skillLibrary.editor.descriptionHint')}</span>
              </label>
              <label className="block space-y-1">
                <span className="text-sm font-medium">{t('skillLibrary.editor.body')}</span>
                <textarea value={draft.body} onChange={(event) => editDraft({ body: event.target.value })} rows={16} spellCheck={false} placeholder={t('skillLibrary.editor.bodyPlaceholder')} className={cn(fieldClassName, 'font-mono text-xs leading-relaxed')} />
              </label>
              {draft.files.length > 0 && (
                <div className="text-xs text-muted-foreground">
                  <div>{t('skillLibrary.editor.files')}</div>
                  <div className="mt-1 max-h-24 overflow-y-auto break-all font-mono">{draft.files.join(', ')}</div>
                </div>
              )}
            </>
          )}

          {!skill && (
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-sm font-medium">{t('skillLibrary.editor.where')}</span>
                <select value={folder} onChange={(event) => setFolder(event.target.value)} className={fieldClassName}>
                  <option value="">{t('skillLibrary.allProjects')}</option>
                  {folders.map((path) => <option key={path} value={path}>{path}</option>)}
                </select>
              </label>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">{t('skillLibrary.editor.who')}</legend>
                <div className="flex gap-4 py-2">
                  {PROVIDERS.map(({ id, label }) => (
                    <label key={id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={providers.includes(id)}
                        // 늘 같은 순서로 두어 원본이 놓이는 자리가 누른 순서에 따라 달라지지 않게 한다.
                        onChange={(event) => setProviders(PROVIDERS.map((item) => item.id).filter((item) => (item === id ? event.target.checked : providers.includes(item))))}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          )}

          {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{error}</div>}
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={isSaving}>{t('common:buttons.cancel')}</Button>
          <Button type="button" size="sm" onClick={() => void save()} disabled={!canSave}>
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('common:buttons.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
