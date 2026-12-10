#!/usr/bin/env node
/**
 * AI 에게 붙이는 신호 도구(MCP, stdio). 실행마다 앱이 띄우며, 주소와 토큰은 환경
 * 변수로 받는다. 도구는 앱 서버의 `/api/agent-signals` 를 부를 뿐이다 — 그래서
 * Codex 샌드박스 안에서도(파일·네트워크가 막혀도) 쓸 수 있다.
 */

type JsonRpcRequest = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> };

const apiUrl = (process.env.AI_CLI_SIGNAL_URL || '').replace(/\/$/u, '');
const apiToken = process.env.AI_CLI_SIGNAL_TOKEN || '';

const tools = [
  {
    name: 'signal_whoami',
    description: 'Show this conversation\'s own signal address (#xxxxxxxx). Inside a team room it is the room\'s address.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'signal_targets',
    description: 'Find other conversations in this app (any project folder) you can send a signal to. Returns their title, project and address.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Part of a title, project folder name or address. Empty lists recent ones.' } },
    },
  },
  {
    name: 'signal_send',
    description: 'Send a message to another conversation now. If it is idle it wakes up and works on it; if busy it gets it right after. The receiver sees who sent it and can answer back to your address. Write a self-contained message: what you need and what to report back.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Address like "#1a2b3c4d" (preferred), a conversation title, or "<project folder>/<title>".' },
        message: { type: 'string', description: 'The full message.' },
      },
      required: ['to', 'message'],
    },
  },
  {
    name: 'signal_inbox',
    description: 'Read signals sent to this conversation that have not been delivered yet, and optionally wait for one (e.g. a reply you asked for). Messages read here are not delivered again later.',
    inputSchema: {
      type: 'object',
      properties: { wait_seconds: { type: 'number', description: 'Wait up to this many seconds (max 120) for a message. 0 returns immediately.' } },
    },
  },
] as const;

async function call(pathName: string, input: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
  if (!apiUrl || !apiToken) {
    throw new Error('Signal tools are not configured for this run.');
  }
  const response = await fetch(`${apiUrl}/${pathName}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json() as { success?: boolean; data?: unknown; error?: string };
  if (!response.ok || data.success === false) {
    throw new Error(data.error || `Signal API request failed (${response.status})`);
  }
  return data.data;
}

async function callTool(name: string, args: Record<string, unknown>) {
  let result: unknown;
  switch (name) {
    case 'signal_whoami':
      result = await call('whoami', {});
      break;
    case 'signal_targets':
      result = await call('targets', { query: typeof args.query === 'string' ? args.query : '' });
      break;
    case 'signal_send':
      result = await call('send', { to: String(args.to ?? ''), message: String(args.message ?? '') });
      break;
    case 'signal_inbox': {
      const waitSeconds = Math.min(Math.max(Number(args.wait_seconds ?? 0) || 0, 0), 120);
      result = await call('inbox', { waitSeconds }, (waitSeconds + 15) * 1000);
      break;
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
}

async function handle(message: JsonRpcRequest) {
  if (message.method === 'initialize') {
    return { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'ai-cli-signal', version: '1.0.0' } };
  }
  if (message.method === 'tools/list') {
    return { tools };
  }
  if (message.method === 'tools/call') {
    const params = message.params || {};
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    try {
      return await callTool(String(params.name ?? ''), args);
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] };
    }
  }
  if (message.method.startsWith('notifications/')) {
    return undefined;
  }
  if (message.method === 'ping') {
    return {};
  }
  throw new Error(`Unsupported method: ${message.method}`);
}

function write(message: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let newline: number;
  while ((newline = buffer.indexOf('\n')) !== -1) {
    const raw = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!raw) continue;
    void (async () => {
      let request: JsonRpcRequest;
      try {
        request = JSON.parse(raw) as JsonRpcRequest;
      } catch (error) {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: String(error) } });
        return;
      }
      try {
        const result = await handle(request);
        if (request.id !== undefined && result !== undefined) {
          write({ jsonrpc: '2.0', id: request.id, result });
        }
      } catch (error) {
        if (request.id !== undefined) {
          write({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
        }
      }
    })();
  }
});
