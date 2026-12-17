import { api, readApiJson } from '@/shared/api';
import type { NotificationPreferencesState } from '@/shared/types';

/** What a browser notification says and which conversation it opens. */
type ApprovalNotification = {
  sessionId: string;
  provider?: string;
  title: string;
  body: string;
};

/** True while the user can actually see this tab. */
export const isPageAttended = (): boolean => (
  document.visibilityState === 'visible' && document.hasFocus()
);

const canNotify = (): boolean => (
  window.isSecureContext && 'Notification' in window && 'serviceWorker' in navigator
);

/**
 * 알림 허용을 아직 정하지 않았으면 다음 클릭 때 브라우저의 허용 창을 띄운다.
 *
 * 브라우저 대부분이 사용자의 동작 없이 부른 허용 요청을 무시한다. 돌려받은 함수로 거둔다.
 */
export const askNotificationPermissionOnNextClick = (): (() => void) => {
  if (!canNotify() || Notification.permission !== 'default') {
    return () => {};
  }
  const ask = () => { void Notification.requestPermission(); };
  window.addEventListener('click', ask, { once: true });
  return () => window.removeEventListener('click', ask);
};

/**
 * 브라우저 알림을 띄운다. 허용하지 않았거나 설정에서 "확인 필요" 알림을 껐으면 조용히 넘어간다.
 *
 * 웹 푸시를 켜 둔 브라우저에는 서버가 같은 소식을 이미 보내므로 여기서는 띄우지 않는다.
 */
export const showApprovalNotification = async ({
  sessionId,
  provider = 'claude',
  title,
  body,
}: ApprovalNotification): Promise<void> => {
  if (!canNotify() || Notification.permission !== 'granted') {
    return;
  }

  try {
    const { preferences } = await readApiJson<{ preferences?: NotificationPreferencesState }>(
      await api.settings.notificationPreferences(),
    );
    if (preferences?.events?.actionRequired === false) {
      return;
    }

    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      return;
    }
    if (preferences?.channels?.webPush && await registration.pushManager?.getSubscription()) {
      return;
    }

    const code = 'permission.required';
    await registration.showNotification(title, {
      body,
      icon: '/logo-256.png',
      badge: '/logo-128.png',
      // 여러 탭이 같은 요청을 알려도 하나로 겹치게 한다.
      tag: `${provider}:${sessionId}:${code}`,
      data: { sessionId, provider, code },
    });
  } catch (error) {
    console.warn('[ApprovalAlerts] Could not show a notification:', error);
  }
};

/**
 * 탭 제목 앞에 표시를 붙여 두고, 떼는 함수를 돌려준다.
 *
 * 대화를 옮기거나 이름이 바뀌면 제목이 통째로 다시 쓰이므로 떼기 전까지 1초마다 다시 붙인다.
 */
export const holdTitleMark = (label: string): (() => void) => {
  const mark = `🔔 ${label} · `;
  const apply = () => {
    if (!document.title.includes(mark)) {
      document.title = `${mark}${document.title}`;
    }
  };
  apply();
  const timer = window.setInterval(apply, 1000);
  return () => {
    window.clearInterval(timer);
    document.title = document.title.replace(mark, '');
  };
};
