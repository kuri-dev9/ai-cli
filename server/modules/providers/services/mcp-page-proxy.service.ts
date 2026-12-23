import http from 'node:http';
import https from 'node:https';

import type { NextFunction, Request, Response } from 'express';

/** 관리 페이지를 ai-cli 주소 아래로 넘겨 주는 경로. 터널로 밖에서 들어와도 이 맥 안의 페이지가 열린다. */
export const MCP_PAGE_PREFIX = '/mcp-page';

/** 연결마다 따로 의미가 있어 그대로 넘기면 안 되는 헤더. */
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

type McpPageProxyOptions = {
  /** 관리 규격이 알려 준 페이지의 열쇠를 origin 으로 바꾼다. 모르는 열쇠면 null. */
  resolveOrigin(key: string): Promise<string | null>;
  /** ai-cli 가 스스로 쓰는 쿠키 이름. 위로 넘기지 않는다. */
  ownCookieNames: string[];
};

const firstHeader = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value)?.split(',')[0]?.trim() || undefined;

/** ai-cli 의 쿠키만 빼고 나머지(관리 페이지가 심은 것)는 넘긴다. */
function stripOwnCookies(cookie: string | undefined, ownNames: string[]): string | undefined {
  if (!cookie) return undefined;
  const kept = cookie.split(';').map((part) => part.trim())
    .filter((part) => part && !ownNames.includes(part.split('=')[0].trim()));
  return kept.length > 0 ? kept.join('; ') : undefined;
}

/** 관리 페이지가 `Path=/` 로 심는 쿠키를 접두사 아래로 가둔다. ai-cli 쿠키와 섞이지 않게 한다. */
export function rewriteSetCookie(cookie: string, prefix: string): string {
  const parts = cookie.split(';').map((part) => part.trim()).filter((part) => !/^domain=/iu.test(part));
  let hasPath = false;
  const rewritten = parts.map((part) => {
    const match = /^path=(.*)$/iu.exec(part);
    if (!match) return part;
    hasPath = true;
    const path = match[1].trim() || '/';
    return `Path=${prefix}${path.startsWith('/') ? path : `/${path}`}`;
  });
  if (!hasPath) rewritten.push(`Path=${prefix}/`);
  return rewritten.join('; ');
}

/** 관리 페이지가 자기 주소로 돌려보내면 접두사가 붙은 주소로 바꾼다. 다른 곳으로 가는 것은 그대로 둔다. */
export function rewriteLocation(location: string, origin: string, prefix: string): string {
  if (location.startsWith('/') && !location.startsWith('//')) return `${prefix}${location}`;
  try {
    const url = new URL(location);
    if (url.origin === origin) return `${prefix}${url.pathname}${url.search}${url.hash}`;
  } catch {
    // 상대 주소(`../x`)는 브라우저가 지금 주소에 붙여 풀므로 그대로 둔다.
  }
  return location;
}

/**
 * Used by the server entrypoint at `/mcp-page`: `/mcp-page/<열쇠>/<경로>` 를 관리 페이지로 넘긴다.
 * 로그인 확인은 앞에서 끝난 뒤에 온다. 본문은 쌓지 않고 양쪽으로 흘려 보낸다.
 */
export function createMcpPageProxy({ resolveOrigin, ownCookieNames }: McpPageProxyOptions) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const match = /^\/([a-f0-9]{12})(\/.*)?$/u.exec(req.url);
    if (!match) {
      res.status(404).type('text/plain').send('알 수 없는 MCP 페이지입니다');
      return;
    }
    const [, key, rest] = match;
    const prefix = `${MCP_PAGE_PREFIX}/${key}`;
    // 접두사만 오면 끝에 / 를 붙여야 페이지의 상대 주소가 접두사 아래로 풀린다.
    if (!rest) {
      res.redirect(301, `${prefix}/`);
      return;
    }

    let origin: string | null;
    try {
      origin = await resolveOrigin(key);
    } catch (error) {
      next(error);
      return;
    }
    if (!origin) {
      res.status(404).type('text/plain').send('알 수 없는 MCP 페이지입니다. 설정 > MCP 서버를 다시 열어 주세요');
      return;
    }

    const target = new URL(rest, origin);
    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined || HOP_BY_HOP.has(name) || name === 'authorization' || name === 'cookie' || name === 'host') continue;
      if (name.startsWith('x-forwarded-')) continue;
      headers[name] = value;
    }
    const cookie = stripOwnCookies(req.headers.cookie, ownCookieNames);
    if (cookie) headers.cookie = cookie;
    headers.host = target.host;

    const publicHost = firstHeader(req.headers['x-forwarded-host']) ?? req.headers.host ?? target.host;
    const publicProto = firstHeader(req.headers['x-forwarded-proto']) ?? ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http');
    // 브라우저가 붙인 Origin 은 ai-cli 주소다. 관리 페이지의 같은 출처 검사에 걸리지 않게 대상 주소로 바꾼다.
    if (typeof req.headers.origin === 'string' && req.headers.origin === `${publicProto}://${publicHost}`) {
      headers.origin = origin;
    }
    headers['x-forwarded-proto'] = publicProto;
    headers['x-forwarded-host'] = publicHost;
    headers['x-forwarded-prefix'] = prefix;
    const forwardedFor = firstHeader(req.headers['x-forwarded-for']);
    const clientIp = req.socket.remoteAddress;
    headers['x-forwarded-for'] = [forwardedFor, clientIp].filter(Boolean).join(', ');

    const transport = target.protocol === 'https:' ? https : http;
    const upstream = transport.request(target, { method: req.method, headers }, (upstreamResponse) => {
      const responseHeaders: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(upstreamResponse.headers)) {
        if (value === undefined || HOP_BY_HOP.has(name)) continue;
        if (name === 'set-cookie') {
          responseHeaders[name] = (Array.isArray(value) ? value : [value]).map((entry) => rewriteSetCookie(entry, prefix));
        } else if (name === 'location' && typeof value === 'string') {
          responseHeaders[name] = rewriteLocation(value, origin, prefix);
        } else {
          responseHeaders[name] = value;
        }
      }
      res.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders);
      upstreamResponse.pipe(res);
    });

    upstream.on('error', (error) => {
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      res.status(502).type('text/plain').send('MCP 관리 페이지가 응답하지 않습니다');
    });
    // 사용자가 페이지를 닫으면 위쪽 요청도 끊는다.
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  };
}
