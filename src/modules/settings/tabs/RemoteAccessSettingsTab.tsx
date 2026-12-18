import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Globe, Loader2, Send } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { api, readApiJson } from '@/shared/api';
import { copyTextToClipboard } from '@/shared/utils';
import type { RemoteAccessState } from '@/shared/types';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';

/** 켜는 중이거나 끊겨 다시 열 예정이면 상태를 이 간격으로 다시 본다. */
const POLL_MS = 3000;

const readState = async (request: Promise<Response>): Promise<RemoteAccessState | null> => {
  try {
    return await readApiJson<RemoteAccessState>(await request);
  } catch {
    return null;
  }
};

/**
 * 설정의 "외부 연결" 탭. ai-cli 전체를 cloudflared 임시 터널로 바깥에 열고 닫는다.
 * 켜 두면 서버를 다시 띄우거나 터널이 끊겨도 다시 열고, 주소가 바뀌면 텔레그램 봇으로 알린다.
 */
export default function RemoteAccessSettingsTab() {
  const { t } = useTranslation('settings');
  // 서버가 알려 준 지금 상태. 처음 읽기 전에는 null.
  const [state, setState] = useState<RemoteAccessState | null>(null);
  // 켜기·끄기 요청을 보내 놓고 기다리는 중인지.
  const [busy, setBusy] = useState(false);
  // 주소를 방금 복사했는지. 잠깐 체크 표시를 보여 준다.
  const [copied, setCopied] = useState(false);
  // 시험 알림 결과. 보냈으면 'sent', 보낼 곳이 없으면 'unavailable'.
  const [testResult, setTestResult] = useState<'sent' | 'unavailable' | null>(null);

  const load = useCallback(async () => {
    const next = await readState(api.remoteAccess.state());
    if (next) setState(next);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const tunnelState = state?.tunnel.state ?? 'off';
  const waiting = tunnelState === 'starting' || (state?.enabled === true && tunnelState === 'error');
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  const toggle = async (enable: boolean) => {
    setBusy(true);
    const next = await readState(enable ? api.remoteAccess.start() : api.remoteAccess.stop());
    if (next) setState(next);
    setBusy(false);
  };

  const setNotify = async (value: boolean) => {
    const next = await readState(api.remoteAccess.updateSettings({ notifyTelegram: value }));
    if (next) setState(next);
  };

  const sendTest = async () => {
    try {
      const body = await readApiJson<{ sent: boolean }>(await api.remoteAccess.testNotify());
      setTestResult(body.sent ? 'sent' : 'unavailable');
    } catch {
      setTestResult('unavailable');
    }
  };

  const url = state?.tunnel.url ?? null;
  const copy = async () => {
    if (url && await copyTextToClipboard(url)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  const statusText = (() => {
    if (busy || tunnelState === 'starting') return t('remoteAccess.status.starting');
    if (tunnelState === 'on') return t('remoteAccess.status.on');
    if (tunnelState === 'error') {
      return state?.enabled && state.retryAt
        ? t('remoteAccess.status.retrying', { error: state.tunnel.error ?? '' })
        : t('remoteAccess.status.error', { error: state?.tunnel.error ?? '' });
    }
    return t('remoteAccess.status.off');
  })();

  return (
    <div className="space-y-8">
      <SettingsSection title={t('remoteAccess.title')} description={t('remoteAccess.description')}>
        <SettingsCard divided>
          <SettingsRow label={t('remoteAccess.enable')} description={statusText}>
            <div className="flex items-center gap-2">
              {(busy || tunnelState === 'starting') && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
              <SettingsToggle
                checked={state?.enabled ?? false}
                onChange={(value) => void toggle(value)}
                ariaLabel={t('remoteAccess.enable')}
                disabled={busy || state === null}
              />
            </div>
          </SettingsRow>
          {url && (
            <div className="flex flex-wrap items-center gap-2 px-4 py-4">
              <Globe className="h-4 w-4 flex-none text-primary" />
              <code className="min-w-0 flex-1 truncate text-sm text-foreground">{url}</code>
              <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
                {copied ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
                {copied ? t('remoteAccess.copied') : t('remoteAccess.copy')}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}>
                <ExternalLink className="mr-1 h-3.5 w-3.5" />
                {t('remoteAccess.open')}
              </Button>
            </div>
          )}
        </SettingsCard>
        <div className="mt-3 flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
          <span>{t('remoteAccess.warning')}</span>
        </div>
      </SettingsSection>

      <SettingsSection title={t('remoteAccess.notifyTitle')} description={t('remoteAccess.notifyDescription')}>
        <SettingsCard divided>
          <SettingsRow
            label={t('remoteAccess.notifyTelegram')}
            description={state && !state.telegramReady ? t('remoteAccess.telegramNotReady') : t('remoteAccess.notifyTelegramHint')}
          >
            <SettingsToggle
              checked={state?.notifyTelegram ?? true}
              onChange={(value) => void setNotify(value)}
              ariaLabel={t('remoteAccess.notifyTelegram')}
              disabled={state === null}
            />
          </SettingsRow>
          <SettingsRow
            label={t('remoteAccess.testNotify')}
            description={testResult === 'sent'
              ? t('remoteAccess.testSent')
              : testResult === 'unavailable' ? t('remoteAccess.telegramNotReady') : t('remoteAccess.testNotifyHint')}
          >
            <Button type="button" variant="outline" size="sm" onClick={() => void sendTest()} disabled={state === null}>
              <Send className="mr-1 h-3.5 w-3.5" />
              {t('remoteAccess.testNotifyButton')}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
