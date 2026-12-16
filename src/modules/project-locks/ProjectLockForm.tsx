import { useState } from 'react';
import type { FormEvent } from 'react';
import { Loader2, Lock, LockOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, ApiRequestError } from '@/shared/api';
import { changeProjectLocks, useProjectLocks } from '@/shared/projectLocks';
import { Button, Input } from '@/shared/ui';

type LockMode = 'lock' | 'unlock' | 'unlocked' | 'change';

type ProjectLockFormProps = {
  /** `project:<id>`, `session:<id>`, `group:<id>` 가운데 하나. */
  lockKey: string;
  /** 있으면 취소 단추를 둔다. 설정 창 안에서는 그 창의 닫기가 대신한다. */
  onCancel?: () => void;
  /** 잠금이 바뀐 뒤에 부른다. 인자는 방금 한 일이며 `unlocked` 는 다시 잠근 것이다. */
  onDone?: (mode: LockMode) => void;
};

/**
 * Used by the sidebar's lock dialog and the project and session settings to lock, unlock, re-lock,
 * or change one lock's password.
 *
 * 잠금을 없애는 길은 여기 없다. 서버 컴퓨터에서 `./ac.sh unlock` 으로만 없앤다.
 */
export default function ProjectLockForm({ lockKey, onCancel, onDone }: ProjectLockFormProps) {
  const { t } = useTranslation('sidebar');
  const { locks } = useProjectLocks();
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

  const lock = locks.find((entry) => entry.key === lockKey);
  const mode: LockMode = isChanging ? 'change' : !lock ? 'lock' : lock.isUnlocked ? 'unlocked' : 'unlock';
  const needsPassword = mode === 'unlock' || mode === 'change';
  const needsNewPassword = mode === 'change' || mode === 'lock';
  const isMismatched = needsNewPassword && confirmation !== '' && confirmation !== newPassword;
  const canSubmit = !isBusy
    && (!needsPassword || password !== '')
    && (!needsNewPassword || (newPassword !== '' && confirmation === newPassword));

  const request = () => {
    if (mode === 'lock') return api.projectLocks.lock(lockKey, newPassword);
    if (mode === 'unlock') return api.projectLocks.unlock(lockKey, password);
    if (mode === 'change') return api.projectLocks.setPassword(lockKey, password, newPassword);
    return api.projectLocks.relock(lockKey);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // 포털로 띄운 창이라도 React 이벤트는 사이드바 행까지 올라간다.
    event.stopPropagation();
    if (!canSubmit) return;
    setIsBusy(true);
    setError(null);
    try {
      await changeProjectLocks(request());
      setPassword('');
      setNewPassword('');
      setConfirmation('');
      setIsChanging(false);
      onDone?.(mode);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      const code = reason instanceof ApiRequestError ? reason.code : undefined;
      setError(code ? t(`projectLock.errors.${code}`, { defaultValue: message }) : message);
    } finally {
      setIsBusy(false);
    }
  };

  const stopChanging = () => {
    setIsChanging(false);
    setError(null);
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
    <form onSubmit={(event) => void submit(event)} className="space-y-3">
      <div className="flex items-start gap-2 text-sm text-muted-foreground">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
        <p>{t(`projectLock.description.${mode === 'lock' && lockKey.startsWith('session:') ? 'lockSession' : mode}`)}</p>
      </div>

      {needsPassword && field('password', password, setPassword, false)}
      {needsNewPassword && (
        <>
          {field('newPassword', newPassword, setNewPassword, true)}
          {field('confirmation', confirmation, setConfirmation, true)}
          <p className="text-xs text-muted-foreground">
            {t('projectLock.passwordHint')} {t('projectLock.removeHint', { command: './ac.sh unlock' })}
          </p>
        </>
      )}
      {(isMismatched || error) && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {isMismatched ? t('projectLock.mismatch') : error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {lock && !isChanging && (
          <button
            type="button"
            onClick={() => { setIsChanging(true); setError(null); }}
            className="mr-auto text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {t('projectLock.actions.change')}
          </button>
        )}
        {(isChanging || onCancel) && (
          <Button type="button" size="sm" variant="outline" onClick={isChanging ? stopChanging : onCancel}>
            {t('projectLock.actions.cancel')}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {isBusy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
          {t(`projectLock.submit.${mode}`)}
        </Button>
      </div>
    </form>
  );
}
