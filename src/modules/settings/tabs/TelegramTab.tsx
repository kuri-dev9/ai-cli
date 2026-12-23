import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { BookOpen, CheckCircle2, ExternalLink, Loader2, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useTranslation } from 'react-i18next';

import { Button, Input } from '@/shared/ui';
import { api, readApiJson } from '@/shared/api';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import TelegramBotGuide from '@/modules/settings/tabs/TelegramBotGuide';
import type {
  TelegramChatDiscovery,
  TelegramPairingStatus,
  TelegramPermissionMode,
  TelegramSettingsState,
  TelegramSettingsUpdate,
} from '@/shared/types';

/** 설정이 없을 때(첫 로드 실패 포함) 화면이 기대는 빈 값. */
const EMPTY_SETTINGS: TelegramSettingsState = {
  enabled: false,
  botToken: '',
  hasToken: false,
  allowedChatIds: [],
  fromEnvironment: false,
  running: false,
  botUsername: null,
  permissionMode: 'ask',
  notifyOnCompletion: false,
};

/**
 * 고를 수 있는 권한과, 각각이 무슨 뜻인지.
 *
 * 설명을 길게 쓰는 이유: 승인 창이 폰에 뜨지 않는다는 사실을 모르면 `ask` 가
 * 왜 답답한지, `full` 이 왜 위험한지 둘 다 알 수 없다.
 */
const PERMISSION_MODES: TelegramPermissionMode[] = ['ask', 'read', 'full'];

/** 연결 링크를 연 뒤 시작을 눌렀는지 보는 간격. */
const PAIRING_POLL_MS = 2000;

/**
 * 서버 응답에서 설정 객체를 꺼낸다.
 *
 * 텔레그램 라우트는 설정 객체를 그대로 돌려주지만, 이 저장소의 다른 라우트는
 * `{ success, data }` 봉투에 싸서 준다. 어느 쪽이 와도 화면이 깨지지 않도록
 * 여기서 한 번 벗겨 둔다.
 */
function unwrapSettings(payload: unknown): TelegramSettingsState {
  const raw = payload as { data?: unknown } | null;
  const source = (raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object'
    ? raw.data
    : raw) as Partial<TelegramSettingsState> | null;

  return {
    enabled: source?.enabled === true,
    botToken: typeof source?.botToken === 'string' ? source.botToken : '',
    hasToken: source?.hasToken === true,
    allowedChatIds: Array.isArray(source?.allowedChatIds) ? source.allowedChatIds : [],
    fromEnvironment: source?.fromEnvironment === true,
    running: source?.running === true,
    botUsername: typeof source?.botUsername === 'string' ? source.botUsername : null,
    permissionMode: PERMISSION_MODES.includes(source?.permissionMode as TelegramPermissionMode)
      ? (source?.permissionMode as TelegramPermissionMode)
      : 'ask',
    notifyOnCompletion: source?.notifyOnCompletion === true,
  };
}

/** 쉼표·공백·줄바꿈으로 나눠 chat id 후보를 뽑는다. 붙여넣기 한 번으로 여러 개를 넣을 수 있게. */
function parseChatIds(value: string): { ids: number[]; hasInvalid: boolean } {
  const tokens = value.split(/[\s,]+/).filter(Boolean);
  const ids: number[] = [];
  let hasInvalid = false;

  for (const token of tokens) {
    // 음수 chat id(그룹)도 유효하므로 부호는 허용한다.
    if (!/^-?\d+$/.test(token)) {
      hasInvalid = true;
      continue;
    }
    ids.push(Number.parseInt(token, 10));
  }

  return { ids, hasInvalid };
}

const formatRemaining = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/**
 * Rendered by Settings for the "telegram" tab.
 *
 * 순서대로 따라가면 끝나게 짰다. ① 봇 토큰을 붙여 넣으면 바로 확인하고 저장한다.
 * ② "텔레그램에서 열기"(또는 QR)로 봇을 열고 시작을 누르면 그 대화가 연결된다.
 * 따로 누를 저장 버튼은 없다 — 바꾸는 즉시 저장한다.
 */
export default function TelegramTab() {
  const { t } = useTranslation('settings');

  // 서버에 저장된 설정. 처음 읽기 전에는 null.
  const [settings, setSettings] = useState<TelegramSettingsState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 새로 붙여 넣는 토큰. 저장된 토큰은 마스킹된 값만 오므로 여기 채우지 않는다.
  const [tokenDraft, setTokenDraft] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [isCheckingToken, setIsCheckingToken] = useState(false);
  // "봇 만드는 법" 을 펼쳤는지.
  const [guideOpen, setGuideOpen] = useState(false);

  // "텔레그램에서 열기" 연결 상태와 그 링크의 QR.
  const [pairing, setPairing] = useState<TelegramPairingStatus | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [isStartingPairing, setIsStartingPairing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // 고급: chat id 직접 넣기·찾기.
  const [chatIdDraft, setChatIdDraft] = useState('');
  const [chatIdError, setChatIdError] = useState<string | null>(null);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [discovery, setDiscovery] = useState<TelegramChatDiscovery | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    const response = await api.telegram.settings();
    setSettings(unwrapSettings(await readApiJson<unknown>(response)));
  }, []);

  useEffect(() => {
    let mounted = true;
    setIsLoading(true);
    void loadSettings()
      .catch(() => {
        if (mounted) setError(t('telegramSettings.loadFailed'));
      })
      .finally(() => {
        if (mounted) setIsLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [loadSettings, t]);

  const save = async (updates: TelegramSettingsUpdate) => {
    setIsSaving(true);
    setError(null);
    try {
      const response = await api.telegram.saveSettings(updates);
      setSettings(unwrapSettings(await readApiJson<unknown>(response)));
    } catch {
      setError(t('telegramSettings.saveFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  const startPairing = useCallback(async () => {
    setIsStartingPairing(true);
    setError(null);
    try {
      const response = await api.telegram.startPairing();
      setPairing(await readApiJson<TelegramPairingStatus>(response));
    } catch {
      setError(t('telegramSettings.pair.failed'));
    } finally {
      setIsStartingPairing(false);
    }
  }, [t]);

  const submitToken = async (event?: FormEvent) => {
    event?.preventDefault();
    const token = tokenDraft.trim();
    if (!token) return;
    setIsCheckingToken(true);
    setTokenError(null);
    try {
      const response = await api.telegram.saveToken(token);
      const body = await readApiJson<{ ok: boolean; error?: string; settings?: unknown }>(response);
      if (!body.ok) {
        setTokenError(body.error || t('telegramSettings.token.invalid'));
        return;
      }
      setTokenDraft('');
      const next = unwrapSettings(body.settings);
      setSettings(next);
      // 아직 연결된 대화가 없으면 바로 다음 단계로 간다.
      if (next.allowedChatIds.length === 0) {
        void startPairing();
      }
    } catch {
      setTokenError(t('telegramSettings.token.invalid'));
    } finally {
      setIsCheckingToken(false);
    }
  };

  // 기다리는 동안 시작을 눌렀는지 본다. 연결되면 설정을 다시 읽는다.
  const waiting = pairing?.state === 'waiting';
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      void (async () => {
        try {
          const next = await readApiJson<TelegramPairingStatus>(await api.telegram.pairingStatus());
          setPairing(next);
          if (next.state === 'paired') await loadSettings();
        } catch {
          // 다음 차례에 다시 본다.
        }
      })();
    }, PAIRING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting, loadSettings]);

  const pairingLink = pairing?.state === 'waiting' ? pairing.link : null;
  useEffect(() => {
    if (!pairingLink) {
      setQrDataUrl(null);
      return;
    }
    let active = true;
    void QRCode.toDataURL(pairingLink, { margin: 1, width: 176 })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [pairingLink]);

  const current = settings ?? EMPTY_SETTINGS;
  const connected = current.hasToken && current.allowedChatIds.length > 0;

  const addChatIds = (value: string) => {
    const { ids, hasInvalid } = parseChatIds(value);
    setChatIdError(hasInvalid ? t('telegramSettings.chatIds.invalid') : null);
    const fresh = ids.filter((id) => !current.allowedChatIds.includes(id));
    if (fresh.length === 0) return;
    setChatIdDraft('');
    void save({ allowedChatIds: [...current.allowedChatIds, ...fresh], enabled: true });
  };

  const removeChatId = (id: number) => {
    void save({ allowedChatIds: current.allowedChatIds.filter((value) => value !== id) });
  };

  const handleDiscover = async () => {
    setIsDiscovering(true);
    setDiscovery(null);
    setDiscoverError(null);
    try {
      const payload = await readApiJson<TelegramChatDiscovery>(await api.telegram.discoverChats());
      setDiscovery({
        chats: Array.isArray(payload?.chats) ? payload.chats : [],
        bridgeRunning: payload?.bridgeRunning === true,
      });
    } catch {
      setDiscoverError(t('telegramSettings.chatIds.discover.failed'));
    } finally {
      setIsDiscovering(false);
    }
  };

  const statusText = (() => {
    if (isLoading && !settings) return t('telegramSettings.status.checking');
    if (!current.hasToken) return t('telegramSettings.status.noToken');
    if (current.allowedChatIds.length === 0) return t('telegramSettings.status.noChatIds');
    if (!current.enabled) return t('telegramSettings.status.disabled');
    if (current.running) return t('telegramSettings.status.running', { count: current.allowedChatIds.length });
    return t('telegramSettings.status.stopped');
  })();

  return (
    <div className="space-y-8">
      <SettingsSection title={t('telegramSettings.sectionTitle')} description={t('telegramSettings.sectionDescription')}>
        <SettingsCard divided>
          <SettingsRow
            label={current.botUsername ? `@${current.botUsername}` : t('telegramSettings.status.prefix')}
            description={statusText}
          >
            {isLoading && !settings ? (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            ) : connected ? (
              <SettingsToggle
                checked={current.enabled}
                onChange={(value) => void save({ enabled: value })}
                ariaLabel={t('telegramSettings.enableAriaLabel')}
                disabled={isSaving}
              />
            ) : null}
          </SettingsRow>
          {connected && (
            <div className="px-4 py-3 text-xs text-muted-foreground">{t('telegramSettings.enableDescription')}</div>
          )}
          {current.fromEnvironment && (
            <div className="px-4 py-3 text-xs text-amber-700 dark:text-amber-300">{t('telegramSettings.fromEnvironment')}</div>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('telegramSettings.token.title')} description={t('telegramSettings.token.description')}>
        <SettingsCard>
          <div className="space-y-3 px-4 py-4">
            <form onSubmit={(event) => void submitToken(event)} className="flex flex-col gap-2 sm:flex-row">
              <Input
                type="password"
                autoComplete="off"
                aria-label={t('telegramSettings.token.label')}
                value={tokenDraft}
                placeholder={current.hasToken ? current.botToken : t('telegramSettings.token.placeholder')}
                onChange={(event) => {
                  setTokenDraft(event.target.value);
                  setTokenError(null);
                }}
                className="h-10 flex-1"
                disabled={isCheckingToken}
              />
              <Button type="submit" size="sm" className="h-10 px-4" disabled={isCheckingToken || !tokenDraft.trim()}>
                {isCheckingToken && <Loader2 className="h-4 w-4 animate-spin" />}
                {isCheckingToken ? t('telegramSettings.token.checking') : t('telegramSettings.token.submit')}
              </Button>
            </form>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              {current.hasToken && current.botUsername && (
                <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {t('telegramSettings.token.verified', { bot: current.botUsername })}
                </span>
              )}
              <button
                type="button"
                onClick={() => setGuideOpen((value) => !value)}
                aria-expanded={guideOpen}
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <BookOpen className="h-3.5 w-3.5" />
                {t('telegramSettings.guide.toggle')}
              </button>
              {current.hasToken && !current.fromEnvironment && (
                <button
                  type="button"
                  onClick={() => void save({ botToken: '' })}
                  disabled={isSaving}
                  className="ml-auto inline-flex items-center gap-1 text-red-600 hover:underline dark:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('telegramSettings.token.clear')}
                </button>
              )}
            </div>

            {tokenError && <p className="text-sm text-red-600 dark:text-red-400">{tokenError}</p>}
            {guideOpen && <TelegramBotGuide />}
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('telegramSettings.pair.title')} description={t('telegramSettings.pair.description')}>
        <SettingsCard>
          <div className="space-y-3 px-4 py-4">
            {pairing?.state === 'paired' && (
              <p role="status" className="flex items-center gap-1 text-sm text-green-600 dark:text-green-400">
                <CheckCircle2 className="h-4 w-4" />
                {t('telegramSettings.pair.paired', { name: pairing.chat?.name ?? pairing.chat?.id ?? '' })}
              </p>
            )}

            {pairing?.state === 'waiting' && pairing.link ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt={t('telegramSettings.pair.qrAlt')}
                    className="h-44 w-44 flex-none rounded-md bg-white p-1"
                  />
                )}
                <div className="space-y-2 text-sm">
                  <p className="text-foreground">{t('telegramSettings.pair.instructions')}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" onClick={() => window.open(pairing.link ?? '', '_blank', 'noopener,noreferrer')}>
                      <ExternalLink className="h-4 w-4" />
                      {t('telegramSettings.pair.open')}
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => void startPairing()}>
                      <RefreshCw className="h-4 w-4" />
                      {t('telegramSettings.pair.renew')}
                    </Button>
                  </div>
                  <p className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('telegramSettings.pair.waiting', { time: formatRemaining((pairing.expiresAt ?? now) - now) })}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {pairing?.state === 'expired' && (
                  <p className="text-sm text-amber-600 dark:text-amber-400">{t('telegramSettings.pair.expired')}</p>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant={connected ? 'outline' : 'default'}
                  onClick={() => void startPairing()}
                  disabled={!current.hasToken || isStartingPairing}
                >
                  {isStartingPairing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  {connected ? t('telegramSettings.pair.addAnother') : t('telegramSettings.pair.start')}
                </Button>
                {!current.hasToken && (
                  <p className="text-xs text-muted-foreground">{t('telegramSettings.pair.needToken')}</p>
                )}
              </div>
            )}

            {current.allowedChatIds.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">{t('telegramSettings.chatIds.connected')}</p>
                <div className="flex flex-wrap gap-2">
                  {current.allowedChatIds.map((id) => (
                    <span
                      key={id}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 py-1 pl-2.5 pr-1 font-mono text-xs text-foreground"
                    >
                      {id}
                      <button
                        type="button"
                        onClick={() => removeChatId(id)}
                        aria-label={t('telegramSettings.chatIds.remove', { id })}
                        className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                        disabled={isSaving}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <details className="rounded-md border border-border/60 px-3 py-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">{t('telegramSettings.chatIds.advanced')}</summary>
              <div className="mt-3 space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    value={chatIdDraft}
                    onChange={(event) => setChatIdDraft(event.target.value)}
                    placeholder={t('telegramSettings.chatIds.placeholder')}
                    aria-label={t('telegramSettings.chatIds.title')}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addChatIds(chatIdDraft);
                      }
                    }}
                    className="h-9 flex-1"
                    inputMode="numeric"
                  />
                  <Button type="button" size="sm" variant="outline" onClick={() => addChatIds(chatIdDraft)} disabled={!chatIdDraft.trim()}>
                    <Plus className="h-4 w-4" />
                    {t('telegramSettings.chatIds.add')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleDiscover()}
                    disabled={isDiscovering || !current.hasToken}
                  >
                    {isDiscovering ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                    {isDiscovering ? t('telegramSettings.chatIds.discover.loading') : t('telegramSettings.chatIds.discover.button')}
                  </Button>
                </div>
                {chatIdError && <p className="text-sm text-red-600 dark:text-red-400">{chatIdError}</p>}
                {discoverError && <p className="text-sm text-red-600 dark:text-red-400">{discoverError}</p>}
                {discovery && (
                  <div className="space-y-2">
                    {discovery.bridgeRunning && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">{t('telegramSettings.chatIds.discover.bridgeRunning')}</p>
                    )}
                    {discovery.chats.length > 0 ? (
                      <ul className="space-y-1">
                        {discovery.chats.map((chat) => (
                          <li key={chat.chatId}>
                            <button
                              type="button"
                              onClick={() => addChatIds(String(chat.chatId))}
                              aria-label={t('telegramSettings.chatIds.discover.select', { id: chat.chatId })}
                              className="w-full rounded-md border border-border bg-background px-3 py-2 text-left text-xs hover:bg-muted"
                            >
                              <span className="text-foreground">{chat.name ?? chat.username ?? chat.chatId}</span>
                              <span className="ml-2 font-mono text-muted-foreground">{chat.chatId}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      !discovery.bridgeRunning && (
                        <p className="text-xs text-amber-600 dark:text-amber-400">{t('telegramSettings.chatIds.discover.empty')}</p>
                      )
                    )}
                  </div>
                )}
              </div>
            </details>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('telegramSettings.options.title')}>
        <SettingsCard divided>
          <SettingsRow
            label={t('telegramSettings.notifyOnCompletionLabel')}
            description={t('telegramSettings.notifyOnCompletionDescription')}
          >
            <SettingsToggle
              checked={current.notifyOnCompletion}
              onChange={(value) => void save({ notifyOnCompletion: value })}
              ariaLabel={t('telegramSettings.notifyOnCompletionAriaLabel')}
              disabled={isSaving || !settings}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('telegramSettings.permissions.title')} description={t('telegramSettings.permissions.description')}>
        <SettingsCard>
          <div className="space-y-2">
            {PERMISSION_MODES.map((mode) => {
              const isSelected = current.permissionMode === mode;
              return (
                <label
                  key={mode}
                  className={`flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors ${
                    isSelected ? 'border-primary bg-primary/5' : 'border-border hover:border-muted-foreground/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="telegram-permission-mode"
                    value={mode}
                    checked={isSelected}
                    onChange={() => void save({ permissionMode: mode })}
                    disabled={isSaving || !settings}
                    className="mt-1 h-4 w-4 shrink-0 accent-primary"
                  />
                  <span className="space-y-1">
                    <span className="block text-sm font-medium text-foreground">
                      {t(`telegramSettings.permissions.modes.${mode}.label`)}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {t(`telegramSettings.permissions.modes.${mode}.description`)}
                    </span>
                  </span>
                </label>
              );
            })}
            {current.permissionMode === 'full' && (
              <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                {t('telegramSettings.permissions.fullWarning')}
              </p>
            )}
            <p className="text-xs text-muted-foreground">{t('telegramSettings.permissions.help')}</p>
          </div>
        </SettingsCard>
      </SettingsSection>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      )}
    </div>
  );
}
