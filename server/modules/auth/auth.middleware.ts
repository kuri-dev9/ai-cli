// @ts-nocheck -- JWT request augmentation is narrowed by Auth route contracts.
import jwt from 'jsonwebtoken';

import { IS_PLATFORM, secretsMatch } from '@/shared/utils.js';

import { userDb, appConfigDb } from '../database/index.js';

// Use env var if set, otherwise auto-generate a unique secret per installation
const JWT_SECRET = process.env.JWT_SECRET || appConfigDb.getOrCreateJwtSecret();

// Optional API key middleware
const validateApiKey = (req, res, next) => {
  // Skip API key validation if not configured
  if (!process.env.API_KEY) {
    return next();
  }
  
  if (!secretsMatch(req.headers['x-api-key'], process.env.API_KEY)) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
};

// JWT authentication middleware
const authenticateToken = async (req, res, next) => {
  // Platform mode:  use single database user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (!user) {
        return res.status(500).json({ error: 'Platform mode: No user found in database' });
      }
      req.user = user;
      return next();
    } catch (error) {
      console.error('Platform mode error:', error);
      return res.status(500).json({ error: 'Platform mode: Failed to fetch user' });
    }
  }

  // Normal OSS JWT validation
  const authHeader = req.headers['authorization'];
  let token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  // Also check query param for SSE endpoints (EventSource can't set headers)
  if (!token && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Access denied. No token provided.',
      code: 'AUTH_TOKEN_INVALID',
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // 쓰임이 정해진 토큰(MCP 페이지 쿠키 등)은 API 를 열지 못한다.
    if (decoded.purpose) throw new jwt.JsonWebTokenError('scoped token');

    // Verify user still exists and is active
    const user = userDb.getUserById(decoded.userId);
    if (!user) {
      res.setHeader('X-Auth-Error', 'invalid-token');
      return res.status(401).json({
        error: 'Invalid token. User not found.',
        code: 'AUTH_TOKEN_INVALID',
      });
    }

    // Auto-refresh: if token is past halfway through its lifetime, issue a new one
    if (decoded.exp && decoded.iat) {
      const now = Math.floor(Date.now() / 1000);
      const halfLife = (decoded.exp - decoded.iat) / 2;
      if (now > decoded.iat + halfLife) {
        const newToken = generateToken(user);
        res.setHeader('X-Refreshed-Token', newToken);
      }
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      res.setHeader('X-Auth-Error', 'session-expired');
      return res.status(401).json({
        error: 'Session expired. Please log in again.',
        code: 'AUTH_TOKEN_EXPIRED',
      });
    }

    console.warn(
      'Token verification failed:',
      error instanceof Error ? error.message : String(error),
    );
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Invalid token',
      code: 'AUTH_TOKEN_INVALID',
    });
  }
};

/**
 * 이 요청이 로그인한 사용자의 것인지만 본다. 응답에는 아무것도 쓰지 않는다.
 * 본문을 읽기 전에 부른다 — 로그인하지 않은 요청에 큰 본문을 읽어 주지 않으려는 것이다.
 */
const hasAuthenticatedSession = (req) => {
  if (IS_PLATFORM) {
    return true;
  }
  const authHeader = req.headers['authorization'];
  const token = (authHeader && authHeader.split(' ')[1]) || req.query?.token;
  if (!token || typeof token !== 'string') {
    return false;
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return !decoded.purpose && Boolean(userDb.getUserById(decoded.userId));
  } catch {
    return false;
  }
};

/**
 * MCP 관리 페이지(`/mcp-page`)를 여는 쿠키. 새 탭 링크에는 Authorization 을 붙일 수 없어
 * 쿠키로 로그인을 확인한다. 그 경로에서만 쓰이고, API 토큰으로는 받아 주지 않는다.
 */
const MCP_PAGE_COOKIE = 'aicli_mcp_page';
const MCP_PAGE_COOKIE_PATH = '/mcp-page';
const MCP_PAGE_TTL_SECONDS = 12 * 60 * 60;

const readCookie = (header, name) => {
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
};

/** 로그인한 요청의 응답에 MCP 페이지 쿠키를 심는다. 설정의 MCP 목록을 읽을 때마다 새로 받는다. */
const issueMcpPageCookie = (req, res, next) => {
  if (req.user) {
    const token = jwt.sign({ userId: req.user.id, purpose: 'mcp-page' }, JWT_SECRET, { expiresIn: MCP_PAGE_TTL_SECONDS });
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
    const secure = proto === 'https' || req.secure ? '; Secure' : '';
    res.append('Set-Cookie', `${MCP_PAGE_COOKIE}=${token}; Path=${MCP_PAGE_COOKIE_PATH}; Max-Age=${MCP_PAGE_TTL_SECONDS}; HttpOnly; SameSite=Strict${secure}`);
  }
  next();
};

/** `/mcp-page` 앞에서 쿠키로 로그인을 확인한다. 없거나 지났으면 다시 여는 법을 알려 준다. */
const requireMcpPageCookie = (req, res, next) => {
  if (IS_PLATFORM) return next();
  const token = readCookie(req.headers.cookie, MCP_PAGE_COOKIE);
  try {
    const decoded = token ? jwt.verify(token, JWT_SECRET) : null;
    if (decoded?.purpose === 'mcp-page' && userDb.getUserById(decoded.userId)) return next();
  } catch {
    // 아래에서 막는다.
  }
  res.status(401).type('text/html; charset=utf-8')
    .send('<!doctype html><meta charset="utf-8"><p>로그인이 필요합니다. ai-cli 의 설정 &gt; MCP 서버에서 페이지를 다시 열어 주세요.</p>');
};

// Generate JWT token
const generateToken = (user) => {
  return jwt.sign(
    {
      userId: user.id,
      username: user.username
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
};

// WebSocket authentication function
const authenticateWebSocket = (token) => {
  // Platform mode: bypass token validation, return first user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (user) {
        return { id: user.id, userId: user.id, username: user.username };
      }
      return null;
    } catch (error) {
      console.error('Platform mode WebSocket error:', error);
      return null;
    }
  }

  // Normal OSS JWT validation
  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.purpose) return null;
    // Verify user actually exists in database (matches REST authenticateToken behavior)
    const user = userDb.getUserById(decoded.userId);
    if (!user) {
      return null;
    }
    return { userId: user.id, username: user.username };
  } catch (error) {
    if (!(error instanceof jwt.TokenExpiredError)) {
      console.warn(
        'WebSocket token verification failed:',
        error instanceof Error ? error.message : String(error),
      );
    }
    return null;
  }
};

export {
  validateApiKey,
  authenticateToken,
  hasAuthenticatedSession,
  generateToken,
  authenticateWebSocket,
  issueMcpPageCookie,
  requireMcpPageCookie,
  MCP_PAGE_COOKIE,
  JWT_SECRET
};
