import fs from 'node:fs';
import path from 'node:path';

/**
 * 에이전트 SDK 새 버전 확인 결과(`scripts/agent-sdk-update.mjs check` 가 남김).
 * watchdog 이 하루에 한 번 확인하고, 설치는 재시작 때 `run.sh` 가 한다. 화면은
 * 이 목록이 비어 있지 않으면 "서버를 재시작하면 적용됩니다"를 띄운다. 같은 버전을 넣다가
 * 검사에 실패한 기록이 있으면 `failed` 를 붙여, 화면이 "검사 실패로 보류" 를 띄운다.
 */
export type AgentSdkUpdate = {
  name: string;
  installed: string | null;
  latest: string;
  /** 재시작 때 이 버전을 넣어 봤다가 검사에 실패해 되돌렸다. 다시 재시작해도 같은 검사를 거친다. */
  failed?: boolean;
};

/** 업데이트 목록을 한 줄로. 스크립트의 `summary` 와 같은 모양이라 실패 기록과 견줄 수 있다. */
const summarize = (updates: AgentSdkUpdate[]): string =>
  updates.map((update) => `${update.name} ${update.installed} → ${update.latest}`).join(', ');

/** 결과 파일을 바뀔 때만 다시 읽는다. `/health` 는 자주 불린다. */
export function createAgentSdkUpdateReader(stateFile: string): () => AgentSdkUpdate[] {
  let cachedMtimeMs = -1;
  let cached: AgentSdkUpdate[] = [];
  return () => {
    try {
      const { mtimeMs } = fs.statSync(stateFile);
      if (mtimeMs !== cachedMtimeMs) {
        const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { updates?: unknown; failed?: { summary?: unknown } };
        const updates = Array.isArray(state.updates)
          ? state.updates.filter((update): update is AgentSdkUpdate => (
            typeof update?.name === 'string' && typeof update?.latest === 'string'
          ))
          : [];
        // 같은 버전을 넣다 실패했으면 "재시작하면 적용" 이 아니다 — 화면이 다르게 알린다.
        const failed = updates.length > 0 && state.failed?.summary === summarize(updates);
        cached = failed ? updates.map((update) => ({ ...update, failed: true })) : updates;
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
