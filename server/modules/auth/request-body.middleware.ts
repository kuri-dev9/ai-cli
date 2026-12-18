import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** 로그인한 요청의 본문 한도. 첨부를 base64 로 싣는 요청이 있어 넉넉히 둔다. */
const AUTHENTICATED_BODY_LIMIT = '50mb';
/** 스스로 인증하는 공개 경로(로그인, 외부 API, 토큰 다리)의 한도. 인증 전이라 작게 둔다. */
const PUBLIC_BODY_LIMIT = '1mb';

type RequestBodyGateOptions = {
  /** `/api` 아래에서 스스로 자격을 확인하는 경로들. 앞부분만 맞으면 된다. */
  publicPrefixes: string[];
  /** 로그인한 사용자의 요청인지. 응답에 손대지 않아야 한다. */
  isAuthenticated(request: Request): boolean;
};

function createBodyParsers(limit: string): RequestHandler[] {
  return [
    express.json({
      limit,
      // 파일 올리기(multipart)는 multer 가 따로 읽는다.
      type: (request) => {
        const contentType = request.headers['content-type'] || '';
        return !contentType.includes('multipart/form-data') && contentType.includes('json');
      },
    }),
    express.urlencoded({ limit, extended: true }),
  ];
}

function runInOrder(handlers: RequestHandler[], request: Request, response: Response, next: NextFunction): void {
  const [first, ...rest] = handlers;
  if (!first) {
    next();
    return;
  }
  first(request, response, (error?: unknown) => {
    if (error) {
      next(error);
      return;
    }
    runInOrder(rest, request, response, next);
  });
}

const isUnder = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

/**
 * `/api` 요청의 본문을 언제, 얼마나 읽을지 정한다.
 *
 * 예전에는 모든 요청의 본문을 인증보다 먼저 50MB 까지 읽었다. 그러면 로그인하지 않은 누구나
 * 서버에 큰 본문을 버퍼링하고 파싱하게 만들 수 있다. 이제 로그인한 요청만 크게 읽고, 스스로
 * 인증하는 공개 경로는 1MB 까지만 읽는다. 둘 다 아니면 읽지 않는다 — 뒤의 인증이 401 을 낸다.
 *
 * 라우트마다 붙이지 않고 `/api` 한곳에 두는 것은 프로젝트 잠금 검사 때문이다. 그 검사는
 * `/api` 전체에서 본문에 실린 id·경로를 보므로, 본문이 그보다 먼저 읽혀 있어야 한다.
 */
export function createRequestBodyGate(options: RequestBodyGateOptions): RequestHandler {
  const authenticatedParsers = createBodyParsers(AUTHENTICATED_BODY_LIMIT);
  const publicParsers = createBodyParsers(PUBLIC_BODY_LIMIT);

  return (request, response, next) => {
    if (options.publicPrefixes.some((prefix) => isUnder(request.path, prefix))) {
      runInOrder(publicParsers, request, response, next);
      return;
    }
    if (options.isAuthenticated(request)) {
      runInOrder(authenticatedParsers, request, response, next);
      return;
    }
    next();
  };
}

/**
 * 본문이 너무 크거나 깨졌을 때 body-parser 가 내는 오류를 413/400 응답으로 바꾼다.
 * 해당하지 않으면 null — 다른 오류 처리로 넘긴다.
 */
export function readBodyParserError(error: unknown): { status: number; code: string; message: string } | null {
  if (
    typeof error !== 'object' || error === null
    || !('expose' in error) || error.expose !== true
    || !('status' in error) || typeof error.status !== 'number' || error.status < 400 || error.status >= 500
    || !('type' in error) || typeof error.type !== 'string'
  ) {
    return null;
  }
  const tooLarge = error.type === 'entity.too.large';
  return {
    status: error.status,
    code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST_BODY',
    message: tooLarge ? '요청 본문이 너무 큽니다' : '요청 본문을 읽을 수 없습니다',
  };
}
