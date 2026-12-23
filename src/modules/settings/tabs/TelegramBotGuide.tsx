import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** BotFather 공식 안내. 화면 설명이 낡았을 때를 위해 함께 건다. */
const BOTFATHER_GUIDE_URL = 'https://core.telegram.org/bots/features#botfather';
const STEP_KEYS = ['open', 'newbot', 'name', 'username', 'token'] as const;

/**
 * 텔레그램 탭의 "봇 만드는 법". BotFather 에서 봇을 만들고 토큰을 받기까지를 단계로 보여 준다.
 * 텔레그램 화면은 자주 바뀌므로 공식 안내 링크도 함께 둔다.
 */
export default function TelegramBotGuide() {
  const { t } = useTranslation('settings');
  return (
    <div className="space-y-3 rounded-md border border-border bg-muted/30 px-4 py-3 text-sm">
      <ol className="list-decimal space-y-2 pl-5">
        {STEP_KEYS.map((key) => (
          <li key={key}>
            <div className="font-medium text-foreground">{t(`telegramSettings.guide.steps.${key}.title`)}</div>
            <div className="text-xs text-muted-foreground">{t(`telegramSettings.guide.steps.${key}.body`)}</div>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted-foreground">{t('telegramSettings.guide.newUi')}</p>
      <a
        href={BOTFATHER_GUIDE_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
      >
        <ExternalLink className="h-3.5 w-3.5" />
        {t('telegramSettings.guide.official')}
      </a>
    </div>
  );
}
