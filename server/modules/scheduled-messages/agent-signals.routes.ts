import express from 'express';
import type { Request, Response } from 'express';

import { verifyAgentSignalToken } from '@/modules/providers/index.js';
import { agentSignalsService } from '@/modules/scheduled-messages/services/agent-signals.service.js';

/**
 * AI 의 신호 도구(MCP)가 부르는 API. 사용자 로그인 대신 실행마다 나눠 준 토큰으로
 * 누가 부르는지 안다. 토큰이 맞지 않으면 아무것도 하지 않는다.
 */
const router = express.Router();

type SignalRequest = Request & { signalSessionId?: string };

router.use((req: SignalRequest, res, next) => {
  const header = String(req.headers.authorization ?? '');
  const token = /^Bearer\s+(\S+)$/iu.exec(header.trim())?.[1] ?? '';
  const sessionId = token ? verifyAgentSignalToken(token) : null;
  if (!sessionId) {
    res.status(401).json({ success: false, error: 'Invalid signal token.' });
    return;
  }
  req.signalSessionId = sessionId;
  next();
});

const body = (req: Request) => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
const text = (value: unknown) => (typeof value === 'string' ? value : '');

router.post('/whoami', (req: SignalRequest, res: Response) => {
  res.json({ success: true, data: agentSignalsService.whoami(req.signalSessionId!) });
});

router.post('/targets', (req: SignalRequest, res: Response) => {
  res.json({ success: true, data: agentSignalsService.targets(req.signalSessionId!, text(body(req).query)) });
});

router.post('/send', (req: SignalRequest, res: Response) => {
  try {
    const input = body(req);
    res.json({ success: true, data: agentSignalsService.send(req.signalSessionId!, text(input.to), text(input.message)) });
  } catch (error) {
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/inbox', async (req: SignalRequest, res: Response) => {
  // 기다리는 동안 도구 쪽이 끊으면 더 기다리지 않는다.
  const controller = new AbortController();
  req.on('close', () => controller.abort());
  const waitSeconds = Number(body(req).waitSeconds ?? 0);
  const data = await agentSignalsService.inbox(req.signalSessionId!, Number.isFinite(waitSeconds) ? waitSeconds : 0, controller.signal);
  if (!res.headersSent) {
    res.json({ success: true, data });
  }
});

export default router;
