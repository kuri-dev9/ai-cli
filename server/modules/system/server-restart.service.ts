import type { AgentSdkUpdate, ServerRestartState } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type ServerRestartDependencies = {
  /** `run.sh` 가 띄운 서버인지. 손으로 띄운 개발 서버를 이걸로 재시작하면 서버가 둘이 된다. */
  isManagedByRunScript(): boolean;
  readAgentSdkUpdates(): AgentSdkUpdate[];
  /** `run.sh restart` 를 돌린다. 성공하면 이 서버가 먼저 꺼지므로, 끝나는 것을 보는 경우는 실패뿐이다. */
  runRestart(): Promise<void>;
  logError(message: string, detail?: string): void;
};

/**
 * 화면의 "서버 재시작". 빌드를 먼저 하고 성공했을 때만 껐다 켜므로, 빌드가 깨지면 이
 * 서버가 그대로 남아 실패를 알려 준다.
 */
export function createServerRestartService(dependencies: ServerRestartDependencies) {
  let status: ServerRestartState['status'] = 'idle';

  return {
    readState(): ServerRestartState {
      return { available: dependencies.isManagedByRunScript(), status };
    },

    restart(): void {
      if (!dependencies.isManagedByRunScript()) {
        throw new AppError('run.sh 로 켠 서버만 화면에서 재시작할 수 있습니다', { code: 'RESTART_UNAVAILABLE', statusCode: 409 });
      }
      if (status === 'running') {
        throw new AppError('이미 재시작하고 있습니다', { code: 'RESTART_RUNNING', statusCode: 409 });
      }
      if (dependencies.readAgentSdkUpdates().some((update) => update.status === 'running')) {
        throw new AppError('설치가 끝난 뒤에 재시작할 수 있습니다', { code: 'AGENT_SDK_UPDATE_RUNNING', statusCode: 409 });
      }
      status = 'running';
      void dependencies.runRestart()
        .then(() => {
          status = 'idle';
        })
        .catch((error: unknown) => {
          status = 'failed';
          dependencies.logError('서버 재시작 실패:', error instanceof Error ? error.message : String(error));
        });
    },
  };
}
