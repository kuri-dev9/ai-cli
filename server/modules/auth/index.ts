// authRoutes: used by the server entrypoint to mount public authentication endpoints.
export { authRoutes } from './auth.module.js';

// authenticateToken: used by the server entrypoint to protect authenticated API modules.
export { authenticateToken } from './auth.middleware.js';
// hasAuthenticatedSession, createRequestBodyGate: used by the server entrypoint to parse bodies only after a login check.
export { hasAuthenticatedSession } from './auth.middleware.js';
export { createRequestBodyGate, readBodyParserError } from './request-body.middleware.js';
// authenticateWebSocket: used by WebSocket setup to verify connection tokens.
export { authenticateWebSocket } from './auth.middleware.js';
// validateApiKey: used by the server entrypoint for optional API-wide key validation.
export { validateApiKey } from './auth.middleware.js';
// issueMcpPageCookie, requireMcpPageCookie, MCP_PAGE_COOKIE: used by the server entrypoint to open MCP admin pages through `/mcp-page` with a cookie.
export { issueMcpPageCookie, requireMcpPageCookie, MCP_PAGE_COOKIE } from './auth.middleware.js';
