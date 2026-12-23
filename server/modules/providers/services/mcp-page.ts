import { mcpManageService } from './mcp-manage.service.js';
import { createMcpPageProxy } from './mcp-page-proxy.service.js';

/** 관리 규격이 알려 준 페이지만 넘기는 `/mcp-page` 처리기. */
export function mcpPageProxy(ownCookieNames: string[]) {
  return createMcpPageProxy({ resolveOrigin: (key) => mcpManageService.resolvePageOrigin(key), ownCookieNames });
}
