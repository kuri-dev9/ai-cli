import { useContext } from 'react';

import { SessionPinsContext } from '@/modules/sidebar/context/SessionPinsContext';

/**
 * 고정 목록과 고정·해제 동작. 사이드바 밖(Provider 없이 그린 단독 행·테스트)에서는
 * null 이라 고정 단추를 그리지 않는다.
 */
export function useSessionPins() {
  return useContext(SessionPinsContext);
}
