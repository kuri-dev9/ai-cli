import fs from 'node:fs';
import path from 'node:path';

import type { AgentSdkUpdate } from '@/shared/types.js';

type UpdateRecord = { installed?: string | null; latest?: string; at?: string; reason?: string };

type UpdateState = {
  updates?: unknown;
  running?: { at?: string; pid?: number; names?: string[]; step?: string };
  failed?: Record<string, UpdateRecord | undefined>;
  applied?: Record<string, UpdateRecord | undefined>;
  skipped?: Record<string, string | undefined>;
};

type ReaderOptions = {
  /** 이 시각보다 뒤에 설치된 버전은 지금 서버가 아직 쓰지 않는다. */
  serverStartedAt: number;
  isProcessAlive?: (pid: number) => boolean;
};

/** 스크립트의 `RUNNING_LIMIT_MS` 와 같다. 프로세스 번호가 다시 쓰이는 경우를 막는다. */
const RUNNING_LIMIT_MS = 60 * 60 * 1000;

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 새 버전 목록을 읽는 함수를 만든다. `/health` 와 system 모듈이 쓴다. 파일은 바뀔 때만
 * 다시 읽지만, 설치 프로세스가 살아 있는지는 부를 때마다 본다 — 중간에 죽으면 파일은
 * 그대로인 채로 "설치 중"이 영영 남기 때문이다.
 */
export function createAgentSdkUpdateReader(stateFile: string, options: ReaderOptions): () => AgentSdkUpdate[] {
  const isAlive = options.isProcessAlive ?? isProcessAlive;
  let cachedMtimeMs = -1;
  let cached: UpdateState = {};

  const readState = (): UpdateState => {
    try {
      const { mtimeMs } = fs.statSync(stateFile);
      if (mtimeMs !== cachedMtimeMs) {
        const parsed: unknown = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        cached = parsed && typeof parsed === 'object' ? parsed as UpdateState : {};
        cachedMtimeMs = mtimeMs;
      }
    } catch {
      cached = {};
      cachedMtimeMs = -1;
    }
    return cached;
  };

  return () => {
    const { updates, running, failed, applied, skipped } = readState();
    const available = (Array.isArray(updates) ? updates : []).filter((update): update is UpdateRecord & { name: string; latest: string } => (
      typeof update?.name === 'string' && typeof update?.latest === 'string'
    ));
    const runningNames = running?.names ?? [];
    const isRunning = typeof running?.pid === 'number'
      && Date.now() - Date.parse(running.at ?? '') < RUNNING_LIMIT_MS
      && isAlive(running.pid);

    const pending = available.flatMap(({ name, installed, latest }): AgentSdkUpdate[] => {
      const base = { name, installed: installed ?? null, latest };
      if (isRunning && runningNames.includes(name)) return [{ ...base, status: 'running', step: running?.step }];
      if (skipped?.[name] === latest) return [];
      if (runningNames.includes(name)) return [{ ...base, status: 'failed', reason: '설치가 중간에 끊겼습니다' }];
      const failure = failed?.[name];
      if (failure?.latest === latest) return [{ ...base, status: 'failed', reason: failure.reason }];
      return [{ ...base, status: 'available' }];
    });

    const waitingForRestart = Object.entries(applied ?? {}).flatMap(([name, record]): AgentSdkUpdate[] => {
      if (typeof record?.latest !== 'string' || !(Date.parse(record.at ?? '') > options.serverStartedAt)) return [];
      // 그 뒤에 더 새 버전이 나왔으면 그쪽만 보여준다.
      if (pending.some((update) => update.name === name)) return [];
      return [{ name, installed: record.installed ?? null, latest: record.latest, status: 'applied' }];
    });

    return [...pending, ...waitingForRestart];
  };
}

export function agentSdkUpdateStateFile(appRoot: string): string {
  return path.join(appRoot, '.run', 'agent-sdk-update.json');
}
