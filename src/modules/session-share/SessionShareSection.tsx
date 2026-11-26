import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Globe, Link2, Loader2, Unlink, Wifi } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import { Button, Input } from '@/shared/ui';
import { copyTextToClipboard } from '@/shared/utils';

/**
 * 세션 설정 안의 "외부 공유".
 *
 * 링크를 만들고, 복사하고, 끊는다. 게스트 질문의 권한은 따로 고르지 않고 이
 * 세션의 권한을 따른다 — 고를 곳이 두 군데면 어느 쪽이 이기는지 헷갈린다.
 * 그래서 여기서는 지금 권한이 무엇이고 그게 게스트에게 무슨 뜻인지만 알린다.
 */

type ShareLink = {
  id: number;
  token: string;
  permissionMode: string;
  /** 예전 서버가 준 링크엔 없다. 없으면 질문 받기·전부 보이기로 본다. */
  allowQuestions?: boolean;
  answersOnly?: boolean;
  expiresAt: string | null;
  createdAt: string;
};

/** 고를 수 있는 유효 기간(시간). 서버(`SHARE_EXPIRY_HOURS`)와 같은 값만 보낸다. */
const EXPIRY_CHOICES = ['1', '24', '168', 'never'] as const;
type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];

type TunnelStatus = {
  state: 'off' | 'starting' | 'on' | 'error';
  url: string | null;
  error: string | null;
};

const TUNNEL_OFF: TunnelStatus = { state: 'off', url: null, error: null };

/**
 * 링크를 누구에게 주느냐에 따라 주소가 다르다.
 * - `lan`: 같은 망(사무실 Wi-Fi 등). 이 PC 의 LAN 주소로 만든다.
 * - `public`: 바깥. 서버가 띄우는 터널 주소, 또는 직접 넣은 외부 주소로 만든다.
 */
type ShareMode = 'lan' | 'public';
const SHARE_MODE_KEY = 'sessionShare.mode';

function readShareMode(): ShareMode {
  try {
    return localStorage.getItem(SHARE_MODE_KEY) === 'public' ? 'public' : 'lan';
  } catch {
    return 'lan';
  }
}

function writeShareMode(mode: ShareMode): void {
  try {
    localStorage.setItem(SHARE_MODE_KEY, mode);
  } catch {
    // 저장하지 못해도 이번 화면에서는 고른 모드로 만든다.
  }
}

/**
 * 바깥으로 여는 링크의 선택. 처음 보는 사람에게 가는 링크라 기본은 "읽기만,
 * 답만" 이다. 한 번 바꾸면 이 브라우저에 남긴다.
 */
type PublicLinkOptions = { allowQuestions: boolean; answersOnly: boolean };
const PUBLIC_LINK_OPTIONS_KEY = 'sessionShare.publicLinkOptions';
const DEFAULT_PUBLIC_LINK_OPTIONS: PublicLinkOptions = { allowQuestions: false, answersOnly: true };

function readPublicLinkOptions(): PublicLinkOptions {
  try {
    const parsed = JSON.parse(localStorage.getItem(PUBLIC_LINK_OPTIONS_KEY) ?? 'null') as Partial<PublicLinkOptions> | null;
    return {
      allowQuestions: typeof parsed?.allowQuestions === 'boolean' ? parsed.allowQuestions : DEFAULT_PUBLIC_LINK_OPTIONS.allowQuestions,
      answersOnly: typeof parsed?.answersOnly === 'boolean' ? parsed.answersOnly : DEFAULT_PUBLIC_LINK_OPTIONS.answersOnly,
    };
  } catch {
    return DEFAULT_PUBLIC_LINK_OPTIONS;
  }
}

function writePublicLinkOptions(options: PublicLinkOptions): void {
  try {
    localStorage.setItem(PUBLIC_LINK_OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // 저장하지 못해도 이번 링크는 고른 대로 만든다.
  }
}

/** 터널 주소는 세션마다 다르지 않다. 한 번 넣으면 이 브라우저에 남긴다. */
const PUBLIC_BASE_URL_KEY = 'sessionShare.publicBaseUrl';

function readPublicBaseUrl(): string {
  try {
    return localStorage.getItem(PUBLIC_BASE_URL_KEY) ?? '';
  } catch {
    return '';
  }
}

function writePublicBaseUrl(value: string): void {
  try {
    if (value) {
      localStorage.setItem(PUBLIC_BASE_URL_KEY, value);
    } else {
      localStorage.removeItem(PUBLIC_BASE_URL_KEY);
    }
  } catch {
    // 저장하지 못해도 이번 링크는 만들 수 있다.
  }
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * 외부 주소가 없을 때 쓸 기본 주소. 지금 화면을 `localhost` 로 열었으면 그 주소는
 * 남이 못 여니, 서버가 알려 준 같은 망 주소(`lanHost`)로 바꾼다. 포트·프로토콜은 그대로 둔다.
 */
export function resolveShareOrigin(location: { protocol: string; hostname: string; port: string; origin: string }, lanHost: string | null): string {
  if (!lanHost || !LOOPBACK_HOSTNAMES.has(location.hostname)) {
    return location.origin;
  }
  return `${location.protocol}//${lanHost}${location.port ? `:${location.port}` : ''}`;
}

/** 링크 주소. 외부 주소를 넣었으면 그쪽, 아니면 지금 연 주소를 쓴다. */
export function buildShareUrl(token: string, publicBaseUrl: string, origin: string = window.location.origin): string {
  const base = (publicBaseUrl.trim() || origin).replace(/\/+$/, '');
  return `${base}/share/${token}`;
}

type SessionShareSectionProps = {
  sessionId: string;
  /** 이 세션의 지금 권한. 게스트 질문도 이 값으로 실행된다. */
  permissionMode: string;
  /** 권한을 사람이 읽는 이름으로. 세션 설정의 권한 버튼과 같은 말을 쓴다. */
  permissionLabel: string;
};

export default function SessionShareSection({ sessionId, permissionMode, permissionLabel }: SessionShareSectionProps) {
  const { t, i18n } = useTranslation('share');
  const [shares, setShares] = useState<ShareLink[] | null>(null);
  const [expiry, setExpiry] = useState<ExpiryChoice>('24');
  const [publicBaseUrl, setPublicBaseUrl] = useState(readPublicBaseUrl);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [lanHost, setLanHost] = useState<string | null>(null);
  const [lanBlocked, setLanBlocked] = useState(false);
  const [mode, setMode] = useState<ShareMode>(readShareMode);
  const [tunnel, setTunnel] = useState<TunnelStatus>(TUNNEL_OFF);
  const [publicOptions, setPublicOptions] = useState<PublicLinkOptions>(readPublicLinkOptions);
  const lanOrigin = resolveShareOrigin(window.location, lanHost);
  // 바깥 모드에서 주소가 아직 없으면 링크를 만들지 않는다. 같은 망 주소로 몰래
  // 바꿔 주면 받은 사람이 못 여는 링크를 보내게 된다.
  const publicOrigin = publicBaseUrl.trim() || tunnel.url || null;
  const linkBase = mode === 'lan' ? lanOrigin : publicOrigin;
  const shareUrl = (token: string) => (linkBase ? buildShareUrl(token, '', linkBase) : null);

  const load = useCallback(async () => {
    try {
      const payload = await readApiJson<{
        shares?: ShareLink[];
        lanHost?: string | null;
        lanBlocked?: boolean;
        tunnel?: TunnelStatus;
      }>(await api.sessionShares.list(sessionId));
      setShares(Array.isArray(payload.shares) ? payload.shares : []);
      setLanHost(typeof payload.lanHost === 'string' && payload.lanHost ? payload.lanHost : null);
      setLanBlocked(payload.lanBlocked === true);
      setTunnel(payload.tunnel ?? TUNNEL_OFF);
    } catch {
      setShares([]);
      setError(t('section.loadFailed'));
    }
  }, [sessionId, t]);

  useEffect(() => {
    setShares(null);
    setError(null);
    void load();
  }, [load]);

  // 열린 링크가 지금 권한과 다르면 맞춘다. 권한은 이 브라우저에만 있어서,
  // 다른 기기에서 바꿨거나 바꾼 뒤 저장이 실패했으면 어긋나 있을 수 있다.
  useEffect(() => {
    if (!shares || !shares.some((share) => share.permissionMode !== permissionMode)) {
      return;
    }
    void api.sessionShares.syncPermission(sessionId, permissionMode)
      .then(() => {
        setShares((previous) => previous?.map((share) => ({ ...share, permissionMode })) ?? previous);
      })
      .catch(() => {});
  }, [permissionMode, sessionId, shares]);

  const changePublicOption = (key: keyof PublicLinkOptions, value: boolean) => {
    setPublicOptions((previous) => {
      const next = { ...previous, [key]: value };
      writePublicLinkOptions(next);
      return next;
    });
  };

  const changeMode = (next: ShareMode) => {
    setMode(next);
    writeShareMode(next);
  };

  const startTunnel = async () => {
    setTunnel({ state: 'starting', url: null, error: null });
    try {
      const payload = await readApiJson<{ tunnel: TunnelStatus }>(await api.sessionShares.startTunnel());
      setTunnel(payload.tunnel);
    } catch (tunnelError) {
      setTunnel({ state: 'error', url: null, error: tunnelError instanceof Error ? tunnelError.message : String(tunnelError) });
    }
  };

  const stopTunnel = async () => {
    try {
      const payload = await readApiJson<{ tunnel: TunnelStatus }>(await api.sessionShares.stopTunnel());
      setTunnel(payload.tunnel);
    } catch {
      setError(t('section.tunnel.stopFailed'));
    }
  };

  const create = async () => {
    setIsCreating(true);
    setError(null);
    try {
      const payload = await readApiJson<{ share: ShareLink }>(await api.sessionShares.create({
        sessionId,
        permissionMode,
        expiresInHours: expiry === 'never' ? null : Number(expiry),
        // 같은 망 링크는 예전처럼 질문 받고 전부 보인다. 고르는 건 바깥 링크만.
        ...(mode === 'public' ? publicOptions : {}),
      }));
      setShares((previous) => [payload.share, ...(previous ?? [])]);
      // 만들자마자 복사해 둔다. 링크를 만든 이유가 곧 누군가에게 보내는 것이다.
      const url = shareUrl(payload.share.token);
      if (url && await copyTextToClipboard(url)) {
        setCopiedId(payload.share.id);
      }
    } catch {
      setError(t('section.createFailed'));
    } finally {
      setIsCreating(false);
    }
  };

  const revoke = async (id: number) => {
    setError(null);
    try {
      await readApiJson(await api.sessionShares.revoke(id));
      setShares((previous) => previous?.filter((share) => share.id !== id) ?? previous);
    } catch {
      setError(t('section.revokeFailed'));
    }
  };

  const copy = async (share: ShareLink) => {
    const url = shareUrl(share.token);
    if (url && await copyTextToClipboard(url)) {
      setCopiedId(share.id);
    }
  };

  const formatDate = (value: string) => {
    try {
      return new Date(value).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return value;
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{t('section.description')}</p>

      <div className="space-y-1 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs">
        <p className="text-foreground">{t('section.permission', { mode: permissionLabel })}</p>
        {permissionMode === 'default' && (
          <p className="text-muted-foreground">{t('section.permissionAsk')}</p>
        )}
        {permissionMode === 'bypassPermissions' && (
          <p className="text-amber-700 dark:text-amber-300">{t('section.permissionDanger')}</p>
        )}
      </div>

      <div className="space-y-2">
        <div role="radiogroup" aria-label={t('section.mode.label')} className="grid grid-cols-2 gap-1 rounded-md bg-muted/50 p-1">
          {(['lan', 'public'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => changeMode(value)}
              className={`flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                mode === value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {value === 'lan' ? <Wifi className="h-3.5 w-3.5" /> : <Globe className="h-3.5 w-3.5" />}
              {t(`section.mode.${value}`)}
            </button>
          ))}
        </div>

        {mode === 'lan' ? (
          <div className="space-y-1">
            <p className="text-[11px] text-muted-foreground">{t('section.lan.hint', { origin: lanOrigin })}</p>
            {lanBlocked && (
              <p className="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                {t('section.lan.firewallBlocked')}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-2 rounded-md border border-border/60 px-3 py-2">
              <div className="min-w-0 flex-1 text-[11px]">
                <p className="font-medium text-foreground">{t('section.tunnel.title')}</p>
                {tunnel.state === 'on' && tunnel.url ? (
                  <p className="truncate font-mono text-muted-foreground" title={tunnel.url}>{tunnel.url}</p>
                ) : tunnel.state === 'starting' ? (
                  <p className="text-muted-foreground">{t('section.tunnel.starting')}</p>
                ) : tunnel.state === 'error' ? (
                  <p className="text-red-600 dark:text-red-400">{t('section.tunnel.failed', { error: tunnel.error ?? '' })}</p>
                ) : (
                  <p className="text-muted-foreground">{t('section.tunnel.description')}</p>
                )}
              </div>
              {tunnel.state === 'on' ? (
                <Button type="button" size="sm" variant="outline" className="h-7 flex-shrink-0 px-2 text-xs" onClick={() => void stopTunnel()}>
                  {t('section.tunnel.stop')}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  className="h-7 flex-shrink-0 px-2 text-xs"
                  disabled={tunnel.state === 'starting'}
                  onClick={() => void startTunnel()}
                >
                  {tunnel.state === 'starting' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('section.tunnel.start')}
                </Button>
              )}
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-foreground">{t('section.publicUrl')}</span>
              <Input
                value={publicBaseUrl}
                onChange={(event) => setPublicBaseUrl(event.target.value)}
                onBlur={() => writePublicBaseUrl(publicBaseUrl.trim())}
                placeholder={t('section.publicUrlPlaceholder')}
                className="h-9 text-sm"
              />
            </label>
            <p className="text-[11px] text-muted-foreground">{t('section.publicUrlHint')}</p>
            <div className="space-y-1.5 rounded-md border border-border/60 px-3 py-2">
              <label className="flex items-start gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={publicOptions.allowQuestions}
                  onChange={(event) => changePublicOption('allowQuestions', event.target.checked)}
                />
                <span>
                  {t('section.options.allowQuestions')}
                  <span className="block text-[11px] text-muted-foreground">{t('section.options.allowQuestionsHint')}</span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={publicOptions.answersOnly}
                  onChange={(event) => changePublicOption('answersOnly', event.target.checked)}
                />
                <span>
                  {t('section.options.answersOnly')}
                  <span className="block text-[11px] text-muted-foreground">{t('section.options.answersOnlyHint')}</span>
                </span>
              </label>
            </div>
          </div>
        )}
      </div>

      <div className="flex gap-2">
        <select
          value={expiry}
          onChange={(event) => setExpiry(event.target.value as ExpiryChoice)}
          aria-label={t('section.expiry')}
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm"
        >
          {EXPIRY_CHOICES.map((choice) => (
            <option key={choice} value={choice}>
              {t('section.expiry')}: {t(`section.expiryOptions.${choice}`)}
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          className="h-9 flex-shrink-0"
          disabled={isCreating || !linkBase}
          onClick={() => void create()}
        >
          {isCreating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
          {isCreating ? t('section.creating') : t('section.create')}
        </Button>
      </div>

      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

      <div className="space-y-1.5">
        <p className="text-xs font-medium text-foreground">{t('section.activeTitle')}</p>
        {shares === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : shares.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('section.empty')}</p>
        ) : (
          <ul className="space-y-1.5">
            {shares.map((share) => (
              <li
                key={share.id}
                className="flex items-center gap-2 rounded-md border border-border/60 px-2 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[11px] text-foreground" title={shareUrl(share.token) ?? undefined}>
                    {shareUrl(share.token) ?? t('section.noAddress')}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {share.expiresAt
                      ? t('section.expiresAt', { date: formatDate(share.expiresAt) })
                      : t('section.noExpiry')}
                    {share.allowQuestions === false && ` · ${t('section.options.readOnlyBadge')}`}
                    {share.answersOnly === true && ` · ${t('section.options.answersOnlyBadge')}`}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 flex-shrink-0 px-2 text-xs"
                  disabled={!linkBase}
                  onClick={() => void copy(share)}
                >
                  {copiedId === share.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === share.id ? t('section.copied') : t('section.copy')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 flex-shrink-0 px-2 text-xs text-red-600 hover:text-red-700 dark:text-red-400"
                  onClick={() => void revoke(share.id)}
                >
                  <Unlink className="h-3.5 w-3.5" />
                  {t('section.revoke')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
