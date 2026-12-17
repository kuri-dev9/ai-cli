import { useTranslation } from 'react-i18next';

/** Rendered by PermissionRequestsBanner under a prompt to say when it closes by itself. */
export function PermissionExpiryNote({ expiresAt }: { expiresAt?: string }) {
  const { t, i18n } = useTranslation('chat');
  const expiry = expiresAt ? new Date(expiresAt) : null;
  if (!expiry || Number.isNaN(expiry.getTime())) {
    return null;
  }
  const time = expiry.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' });
  return (
    <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">
      {t('permissionExpiry.closesAt', { time })}
    </p>
  );
}
