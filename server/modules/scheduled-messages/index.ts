// The HTTP surface for scheduling a message to a session, mounted by the app.
export { default as scheduledMessagesRoutes } from './scheduled-messages.routes.js';

// The timer that sends them, started and stopped with the server.
export {
  initializeScheduledMessageDispatcher,
  closeScheduledMessageDispatcher,
  // 대기열을 지금 한 번 비운다. 타이머를 기다리지 않고 확인하는 테스트가 쓴다.
  dispatchQueuedMessages,
  // 지금 때가 된 예약을 한 번 보낸다. 룸으로 가는 예약을 확인하는 테스트가 쓴다.
  dispatchDueScheduledMessages,
  // 지금 보내라는 신호가 걸렸을 때 다음 확인을 기다리지 않게 깨운다.
  wakeScheduledMessageDispatcher,
} from './services/scheduled-message-dispatcher.service.js';

// 예약을 거는 쪽. `/예약` 명령이 쓴다.
export { scheduledMessagesService } from './services/scheduled-messages.service.js';

// 다른 대화로 보내는 신호. 룸 엔진이 참가자의 답에서 읽어 룸 밖의 대화로 보낸다.
export { peekSignalHop, peekSignalSender, ROOM_REPLY_WINDOW_MS, sendSignalsFromReply } from './services/session-signals.service.js';

// AI 가 일하는 도중에 다른 대화와 주고받는 신호 API. 도구(MCP) 설정은 providers 쪽에 있다.
export { default as agentSignalsRoutes } from './agent-signals.routes.js';
