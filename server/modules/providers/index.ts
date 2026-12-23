export { sessionSynchronizerService } from './services/session-synchronizer.service.js';
export { providerSkillsService } from './services/skills.service.js';
export { providerMcpService } from './services/mcp.service.js';
export { providerRuntimeService } from './services/provider-runtime.service.js';

// resolveContextWindow: used by Commands so /cost can report how much of the
// context window is left, which needs the model's real window rather than the
// one-size-fits-all CONTEXT_WINDOW setting.
export { resolveContextWindow } from './services/context-window.service.js';

// providerModelsService: used by Commands to list models and resolve the active session model.
export { providerModelsService } from './services/provider-models.service.js';

// providerTokenUsageService: used by Rooms to compact a participant session on
// its own once its context window fills up.
export { providerTokenUsageService } from './services/provider-token-usage.service.js';

// sessionsService: used by the websocket module's chat gateway to resolve an
// edited message's resume point, which only the providers module can read, and
// by the Telegram bridge to allocate a session for `/new`.
export { sessionsService } from './services/sessions.service.js';

// providerAuthService: used by the Telegram bridge so `/new` only offers the
// agents that are installed and signed in on this machine.
export { providerAuthService } from './services/provider-auth.service.js';

// localModelField: Projects·Rooms·Websocket 이 로컬 모델 대화를 Claude 와 구별해 화면에 알릴 때 쓴다.
export { localModelField } from './services/claude-local-endpoint.service.js';

// mcpPageProxy: used by the server entrypoint to open MCP admin pages through ai-cli at `/mcp-page`.
export { mcpPageProxy } from './services/mcp-page.js';
export { initializeSessionsWatcher } from './services/sessions-watcher.service.js';
export { closeSessionsWatcher } from './services/sessions-watcher.service.js';
// 실행에 붙이는 신호 도구(MCP)의 토큰. 신호 API 가 요청을 확인할 때 쓴다.
export { issueAgentSignalToken, verifyAgentSignalToken } from './services/signal-address.service.js';
