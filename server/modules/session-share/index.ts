// 세션을 로그인 없이 바깥에 여는 공유 링크.
// 주인 쪽(링크 만들기·끊기)과 게스트 쪽(읽기·질문)을 따로 마운트한다.
export {
  default as sessionShareRoutes,
  createGuestShareRouter,
  createSessionShareRouter,
} from '@/modules/session-share/session-share.routes.js';
export {
  readGuestEvents,
  readGuestSnapshot,
  sendGuestMessage,
  toGuestMessage,
} from '@/modules/session-share/services/session-share.service.js';
// 서버와 따로 사는 cloudflared 터널. 포트 하나에 하나만 뜬다. 외부 연결 설정도 같은 터널을 쓴다.
export { shareTunnelService } from '@/modules/session-share/services/share-tunnel.service.js';
export type { ShareTunnelStatus } from '@/modules/session-share/services/share-tunnel.service.js';
