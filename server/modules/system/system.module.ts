import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import spawn from 'cross-spawn';
import type { Router } from 'express';

import type { AgentSdkUpdate, ServerRestartState } from '@/shared/types.js';

import { createAgentSdkUpdateService } from './agent-sdk-update.service.js';
import { createServerRestartService } from './server-restart.service.js';
import { createSystemRouter } from './system.routes.js';
import { createSystemUpdateService } from './system.service.js';
import { createUpdateStatusService } from './update-status.service.js';

type SystemModuleOptions = {
  appRoot: string;
  installMode: 'git' | 'npm';
  isPlatform: boolean;
  readAgentSdkUpdates: () => AgentSdkUpdate[];
};

function runShellCommand(
  command: string,
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
  onOutput: (output: string) => void,
  onErrorOutput: (errorOutput: string) => void,
): Promise<{ exitCode: number | null; output: string; errorOutput: string }> {
  return new Promise((resolve, reject) => {
    const childProcess = spawn('sh', ['-c', command], {
      cwd: workingDirectory,
      env: environment,
    });
    let output = '';
    let errorOutput = '';

    childProcess.stdout?.on('data', (data: Buffer) => {
      const text = data.toString();
      output += text;
      onOutput(text);
    });
    childProcess.stderr?.on('data', (data: Buffer) => {
      const text = data.toString();
      errorOutput += text;
      onErrorOutput(text);
    });
    childProcess.once('error', reject);
    childProcess.once('close', (exitCode) => {
      resolve({ exitCode, output, errorOutput });
    });
  });
}

/**
 * 서버가 `.env` 에서 읽어 올린 값을 뺀 환경. 그대로 물려주면 검사로 도는 서버 테스트가
 * 실제 DB·포트·텔레그램 봇을 쓰고, 재시작한 서버는 고친 `.env` 대신 예전 값을 쓴다.
 */
function buildChildEnvironment(appRoot: string): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  try {
    for (const line of fs.readFileSync(path.join(appRoot, '.env'), 'utf8').split('\n')) {
      const [key] = line.trim().split('=');
      if (key && !key.startsWith('#')) delete environment[key];
    }
  } catch {
    // .env 가 없으면 서버가 올려 둔 값도 없다.
  }
  return environment;
}

/**
 * 서버와 떨어진 프로세스로 돌린다. 설치는 중간에 끊기면 node_modules 가 반쯤 바뀐 채로
 * 남고, 재시작은 이 서버를 끄는 일이라, 서버가 내려가도 끝까지 가야 한다.
 */
function runDetached(
  appRoot: string,
  command: string,
  args: string[],
  options: { logName: string; appendLog?: boolean; environment: NodeJS.ProcessEnv },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const logFile = path.join(appRoot, 'logs', options.logName);
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const logDescriptor = fs.openSync(logFile, options.appendLog ? 'a' : 'w');
    const childProcess = spawn(command, args, {
      cwd: appRoot,
      env: options.environment,
      detached: true,
      stdio: ['ignore', logDescriptor, logDescriptor],
    });
    fs.closeSync(logDescriptor);
    childProcess.unref();
    childProcess.once('error', reject);
    childProcess.once('close', (exitCode) => {
      if (exitCode === 0) resolve();
      else reject(new Error(`${path.basename(args[0] ?? command)} 종료 코드 ${exitCode} (logs/${options.logName})`));
    });
  });
}

function runAgentSdkScript(appRoot: string, args: string[]): Promise<void> {
  const environment = buildChildEnvironment(appRoot);
  // .env 가 아니라 셸이나 기본값에서 온 것도 검사로 도는 테스트에는 새면 안 된다.
  for (const key of ['DATABASE_PATH', 'SERVER_PORT', 'HOST']) delete environment[key];
  return runDetached(appRoot, process.execPath, [path.join('scripts', 'agent-sdk-update.mjs'), ...args], {
    logName: 'agent-sdk-update.log',
    appendLog: args[0] !== 'apply',
    environment,
  });
}

/** 디스크의 `package.json` 버전. 업데이트로 파일이 바뀌면 재시작 전에도 새 값이 보인다. */
function readInstalledVersion(appRoot: string): string | null {
  try {
    const version = (JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

/** 앱 폴더에서 git 을 돌린다. 네트워크가 막혀도 화면이 오래 기다리지 않게 시간을 둔다. */
function runGit(appRoot: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd: appRoot,
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error((stderr || error.message).trim().split('\n')[0] || 'git 실행 실패'));
        return;
      }
      resolve(stdout);
    });
  });
}

/** `ac.sh` 는 서버를 띄우고 그 프로세스 번호를 적어 둔다. 그 번호가 자기 것인지 본다. */
function isManagedByRunScript(appRoot: string): boolean {
  try {
    return Number(fs.readFileSync(path.join(appRoot, '.run', 'server.pid'), 'utf8').trim()) === process.pid;
  } catch {
    return false;
  }
}

/**
 * Builds the authenticated system router for the server entrypoint using the
 * installation details it already resolves for health and startup metadata.
 * `readServerRestart` feeds the public health response.
 */
export function createSystemModule({ readAgentSdkUpdates, ...options }: SystemModuleOptions): {
  router: Router;
  readServerRestart: () => ServerRestartState;
} {
  const systemUpdateService = createSystemUpdateService({
    ...options,
    homeDirectory: os.homedir(),
    environment: process.env,
    runShellCommand,
    logInfo: (message, detail) => console.log(message, detail ?? ''),
    logError: (message, detail) => console.error(message, detail ?? ''),
  });

  const agentSdkUpdateService = createAgentSdkUpdateService({
    readUpdates: readAgentSdkUpdates,
    runScript: (args) => runAgentSdkScript(options.appRoot, args),
    logError: (message, detail) => console.error(message, detail ?? ''),
  });

  const updateStatusService = createUpdateStatusService({
    installMode: options.installMode,
    readInstalledVersion: () => readInstalledVersion(options.appRoot),
    runGit: (args) => runGit(options.appRoot, args),
    now: () => Date.now(),
  });

  const serverRestartService = createServerRestartService({
    isManagedByRunScript: () => isManagedByRunScript(options.appRoot),
    readAgentSdkUpdates,
    runRestart: () => runDetached(options.appRoot, path.join(options.appRoot, 'ac.sh'), ['restart'], {
      logName: 'restart.log',
      environment: buildChildEnvironment(options.appRoot),
    }),
    logError: (message, detail) => console.error(message, detail ?? ''),
  });

  return {
    router: createSystemRouter(systemUpdateService, agentSdkUpdateService, serverRestartService, updateStatusService),
    readServerRestart: serverRestartService.readState,
  };
}
