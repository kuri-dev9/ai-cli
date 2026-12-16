import { userPreferencesDb } from '@/modules/database/index.js';
import { buildChartPrompt } from '@/shared/schedule-time.js';

/**
 * 이 사용자의 차트 설정에 맞는 AI 안내. Claude·Codex 런타임이 턴마다 부른다.
 *
 * 실행을 시킨 화면이 아니라 저장된 설정을 읽으므로 텔레그램·예약처럼 화면 없이 도는
 * 턴도 같은 값을 따른다. 사용자를 모르거나 저장한 적이 없으면 켜짐·보통이다 —
 * 화면 쪽 기본값(`src/shared/hooks/useChartSettings.ts`)과 같아야 한다.
 */
export function readChartPrompt(userId: string | number | null | undefined): string {
  const id = Number(userId);
  const stored = userId && Number.isInteger(id) ? userPreferencesDb.getPreferences(id).chartSettings : null;
  const { enabled, frequency } = (typeof stored === 'object' && stored !== null ? stored : {}) as {
    enabled?: unknown;
    frequency?: unknown;
  };
  if (enabled === false) return buildChartPrompt('off');
  return buildChartPrompt(frequency === 'less' || frequency === 'more' ? frequency : 'normal');
}
