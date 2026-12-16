import { setTimeout as delay } from 'node:timers/promises';

import type { AgentSdkUpdate } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type AgentSdkUpdateDependencies = {
  readUpdates(): AgentSdkUpdate[];
  /** 스크립트를 돌리고, 끝나면 이행되는 약속을 돌려준다. */
  runScript(args: string[]): Promise<void>;
  logError(message: string, detail?: string): void;
};

/** 스크립트가 "설치 중"을 기록할 때까지 기다리는 한도. 보통 0.1초면 된다. */
const START_WAIT_MS = 3000;

/**
 * 사이드바의 새 버전 상자가 쓰는 설치·건너뛰기. 실제 일은 `scripts/agent-sdk-update.mjs`
 * 가 하고, 여기서는 알리고 있는 패키지만 받아 한 번에 하나씩만 돌게 한다.
 */
export function createAgentSdkUpdateService(dependencies: AgentSdkUpdateDependencies) {
  // 스크립트가 "설치 중"을 기록하기까지 잠깐 틈이 있어, 두 번 눌린 것을 여기서도 막는다.
  let isInstalling = false;

  const findRequested = (names: string[]): AgentSdkUpdate[] => {
    const requested = dependencies.readUpdates().filter((update) => (
      names.includes(update.name) && (update.status === 'available' || update.status === 'failed')
    ));
    if (requested.length === 0) {
      throw new AppError('설치할 새 버전이 없습니다', { code: 'AGENT_SDK_UPDATE_NOT_FOUND', statusCode: 404 });
    }
    return requested;
  };

  const isRecordedAsRunning = () => dependencies.readUpdates().some((update) => update.status === 'running');

  return {
    /**
     * 설치를 시작하고, "설치 중"이 기록되면 돌아온다. 끝까지는 몇 분 걸린다. 기록 전에
     * 돌아오면 화면이 바로 다시 읽었을 때 아직 시작하지 않은 것으로 보인다.
     */
    async startUpdate(names: string[]): Promise<void> {
      if (isInstalling || isRecordedAsRunning()) {
        throw new AppError('이미 설치가 돌고 있습니다', { code: 'AGENT_SDK_UPDATE_RUNNING', statusCode: 409 });
      }
      const requested = findRequested(names);
      isInstalling = true;
      void dependencies.runScript(['apply', ...requested.map((update) => update.name)])
        .catch((error: unknown) => {
          dependencies.logError('에이전트 SDK 설치를 마치지 못했습니다:', error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          isInstalling = false;
        });
      const deadline = Date.now() + START_WAIT_MS;
      while (isInstalling && !isRecordedAsRunning() && Date.now() < deadline) await delay(50);
    },

    /** 지금 알리고 있는 버전만 감춘다. 더 새 버전이 나오면 다시 알린다. */
    async skipVersions(names: string[]): Promise<void> {
      const requested = findRequested(names);
      await dependencies.runScript(['skip', ...requested.map((update) => `${update.name}@${update.latest}`)]);
    },
  };
}
