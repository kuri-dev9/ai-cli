import { useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2, Lock, LockOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, ApiRequestError } from '@/shared/api';
import { changeProjectLocks, closeProjectLock, useProjectLocks } from '@/shared/projectLocks';
import type { ProjectLockTarget } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';

function ProjectLockForm({ target }: { target: ProjectLockTarget }) {
  const { t } = useTranslation('sidebar');
  const { hasPassword, locks } = useProjectLocks();
  // 지금 쓰는 잠금 비밀번호 칸.
  const [password, setPassword] = useState('');
  // 처음 정하거나 바꿀 때 쓰는 새 비밀번호 칸.
  const [newPassword, setNewPassword] = useState('');
  // 새 비밀번호를 한 번 더 적는 칸. 잘못 적으면 자기도 못 연다.
  const [confirmation, setConfirmation] = useState('');
  // 비밀번호 바꾸기 칸을 열었는지.
  const [isChanging, setIsChanging] = useState(false);
  // 서버가 거절한 까닭.
  const [error, setError] = useState<string | null>(null);
  // 응답을 기다리는 동안 두 번 누르지 못하게 한다.
  const [isBusy, setIsBusy] = useState(false);

  const lock = locks.find((entry) => entry.key === target.key);
  const mode = isChanging ? 'change' : !lock ? 'lock' : lock.isUnlocked ? 'unlocked' : 'unlock';
  const needsPassword = mode === 'unlock' || mode === 'change';
  const needsNewPassword = mode === 'change' || (mode === 'lock' && !hasPassword);
  const isMismatched = needsNewPassword && confirmation !== '' && confirmation !== newPassword;
  const canSubmit = !isBusy
    && (!needsPassword || password !== '')
    && (!needsNewPassword || (newPassword !== '' && confirmation === newPassword));

  const run = async (change: () => Promise<void>, onDone = closeProjectLock) => {
    setIsBusy(true);
    setError(null);
    try {
      await change();
      onDone();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      const code = reason instanceof ApiRequestError ? reason.code : undefined;
      setError(code ? t(`projectLock.errors.${code}`, { defaultValue: message }) : message);
    } finally {
      setIsBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (mode === 'unlock') {
      void run(() => changeProjectLocks(api.projectLocks.unlock(target.key, password)));
    } else if (mode === 'unlocked') {
      void run(() => changeProjectLocks(api.projectLocks.relock(target.key)));
    } else if (mode === 'change') {
      void run(() => changeProjectLocks(api.projectLocks.setPassword(password, newPassword)));
    } else {
      void run(async () => {
        if (!hasPassword) await changeProjectLocks(api.projectLocks.setPassword('', newPassword));
        await changeProjectLocks(api.projectLocks.lock(target.key));
      });
    }
  };

  const Icon = mode === 'unlocked' ? LockOpen : Lock;
  const field = (id: string, value: string, onChange: (value: string) => void, isNew: boolean) => (
    <label className="block space-y-1 text-sm text-foreground">
      <span>{t(`projectLock.fields.${id}`)}</span>
      <Input
        type="password"
        name={`project-lock-${id}`}
        // 브라우저가 로그인 비밀번호를 대신 채우지 않게 한다.
        autoComplete={isNew ? 'new-password' : 'off'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );

  return (
    <form onSubmit={submit} className="space-y-4 p-5">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Icon className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-base font-semibold text-foreground">{target.name}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{t(`projectLock.description.${mode}`)}</p>
        </div>
      </div>

      {needsPassword && field('password', password, setPassword, false)}
      {needsNewPassword && (
        <>
          {field('newPassword', newPassword, setNewPassword, true)}
          {field('confirmation', confirmation, setConfirmation, true)}
          <p className="text-xs text-muted-foreground">{t('projectLock.passwordHint')}</p>
        </>
      )}
      {(isMismatched || error) && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {isMismatched ? t('projectLock.mismatch') : error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {hasPassword && !isChanging && (
          <button
            type="button"
            onClick={() => { setIsChanging(true); setError(null); }}
            className="mr-auto text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {t('projectLock.actions.change')}
          </button>
        )}
        {mode === 'unlocked' ? (
          <Button
            type="button"
            variant="outline"
            disabled={isBusy}
            onClick={() => void run(() => changeProjectLocks(api.projectLocks.remove(target.key)))}
          >
            {t('projectLock.actions.remove')}
          </Button>
        ) : (
          <Button type="button" variant="outline" onClick={closeProjectLock}>{t('projectLock.actions.cancel')}</Button>
        )}
        <Button type="submit" disabled={!canSubmit}>
          {isBusy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
          {t(`projectLock.submit.${mode}`)}
        </Button>
      </div>
    </form>
  );
}

/** Rendered by SidebarModals; opens for whichever project or group last asked to be locked or unlocked. */
export default function ProjectLockDialog() {
  const { target } = useProjectLocks();
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) closeProjectLock(); }}>
      <DialogContent className="max-w-sm" aria-label={target?.name}>
        <DialogTitle>{target?.name}</DialogTitle>
        {target && <ProjectLockForm key={target.key} target={target} />}
      </DialogContent>
    </Dialog>
  );
}
