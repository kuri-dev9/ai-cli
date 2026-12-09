import fs from 'node:fs';
import path from 'node:path';

/**
 * 에이전트 SDK 새 버전 확인 결과(`scripts/agent-sdk-update.mjs check` 가 남김).
 * watchdog 이 하루에 한 번 확인하고, 설치는 재시작 때 `run.sh` 가 한다. 화면은
 * 이 목록이 비어 있지 않으면 "서버를 재시작하면 적용됩니다"를 띄운다.
 */
export type AgentSdkUpdate = { name: string; installed: string | null; latest: string };

/** 결과 파일을 바뀔 때만 다시 읽는다. `/health` 는 자주 불린다. */
export function createAgentSdkUpdateReader(stateFile: string): () => AgentSdkUpdate[] {
  let cachedMtimeMs = -1;
  let cached: AgentSdkUpdate[] = [];
  return () => {
    try {
      const { mtimeMs } = fs.statSync(stateFile);
      if (mtimeMs !== cachedMtimeMs) {
        const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { updates?: unknown };
        cached = Array.isArray(state.updates)
          ? state.updates.filter((update): update is AgentSdkUpdate => (
            typeof update?.name === 'string' && typeof update?.latest === 'string'
          ))
          : [];
        cachedMtimeMs = mtimeMs;
      }
    } catch {
      cached = [];
      cachedMtimeMs = -1;
    }
    return cached;
  };
}

export function agentSdkUpdateStateFile(appRoot: string): string {
  return path.join(appRoot, '.run', 'agent-sdk-update.json');
}
