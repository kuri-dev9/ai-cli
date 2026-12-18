// ai-cli 전체를 cloudflared 임시 터널로 바깥에 여는 "외부 연결" 설정.
export { default as remoteAccessRoutes, createRemoteAccessRouter } from '@/modules/remote-access/remote-access.routes.js';
export { remoteAccessService } from '@/modules/remote-access/services/remote-access.service.js';
