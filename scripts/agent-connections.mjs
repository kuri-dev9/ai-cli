// 이 컴퓨터에 연결(로그인)된 에이전트를 찾는다. 쓰지 않는 에이전트의 새 버전을 알리거나,
// 로그인도 안 된 곳에 시험 질문을 보내 멀쩡한 업데이트를 되돌리지 않으려고 본다.
// agent-sdk-update.mjs 와 agent-sdk-smoke.mjs 가 쓴다.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLAUDE_TOKEN_NAMES = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'];

/** 서버처럼 .env 를 읽되, 이미 있는 환경 변수가 이긴다. */
export function readEnvValue(name) {
  if (process.env[name]?.trim()) return process.env[name].trim();
  try {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, '.env'), 'utf8');
    const line = content.split('\n').find((entry) => entry.trim().startsWith(`${name}=`));
    return line ? line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '') || undefined : undefined;
  } catch {
    return undefined;
  }
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** 앱의 `CodexProviderAuth` 와 같은 기준. 로그인 토큰이나 API 키가 있으면 연결된 것이다. */
export function isCodexConnected(homeDirectory = os.homedir()) {
  const auth = readJson(path.join(homeDirectory, '.codex', 'auth.json'));
  return Boolean(auth?.tokens?.id_token || auth?.tokens?.access_token || auth?.OPENAI_API_KEY);
}

/** 설정 화면에 등록된 Claude 계정의 집. DB 를 못 읽으면 기본 집만 본다. */
async function readRegisteredClaudeHomes(homeDirectory) {
  const databasePath = readEnvValue('DATABASE_PATH') ?? path.join(homeDirectory, '.cloudcli', 'auth.db');
  if (!fs.existsSync(databasePath)) return [];
  try {
    const { default: Database } = await import('better-sqlite3');
    const database = new Database(databasePath, { readonly: true });
    try {
      const row = database.prepare("SELECT value FROM app_config WHERE key = 'claude_accounts'").get();
      const accounts = row ? JSON.parse(row.value) : [];
      return accounts.map((account) => account.configDir).filter((configDir) => typeof configDir === 'string' && configDir);
    } finally {
      database.close();
    }
  } catch {
    return [];
  }
}

/**
 * 로그인을 확인할 Claude 집 목록. 로컬 모델용 집은 뺀다 — 거기 적힌 토큰은 로컬 서버의
 * 것이라 Claude 에 로그인했다는 뜻이 아니다. `null` 은 기본 집(`~/.claude`)이다.
 */
export function listClaudeHomes(defaultHome, registeredHomes, homeDirectory = os.homedir()) {
  const localHomes = path.join(homeDirectory, '.claude-code-ui', 'claude-homes');
  return [...new Set([defaultHome ?? null, ...registeredHomes])]
    .filter((home) => home === null || path.dirname(home) !== localHomes);
}

/** 실행 파일에게 직접 묻는다. 키체인에 둔 로그인까지 정확히 안다. 물을 수 없으면 null. */
function askClaudeLogin(home) {
  const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const bundled = path.join(PROJECT_ROOT, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, binaryName);
  const command = readEnvValue('CLAUDE_CLI_PATH') ?? (fs.existsSync(bundled) ? bundled : 'claude');
  const { stdout } = spawnSync(command, ['auth', 'status'], {
    encoding: 'utf8',
    timeout: 15_000,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, ...(home ? { CLAUDE_CONFIG_DIR: home } : {}) },
  });
  try {
    return JSON.parse(stdout).loggedIn === true;
  } catch {
    return null;
  }
}

/** 그 집에 로그인이나 API 키가 있는지. */
export function isClaudeHomeConnected(home, { askLogin = askClaudeLogin, homeDirectory = os.homedir() } = {}) {
  const directory = home ?? path.join(homeDirectory, '.claude');
  const settingsEnv = readJson(path.join(directory, 'settings.json'))?.env;
  if (CLAUDE_TOKEN_NAMES.some((name) => settingsEnv?.[name])) return true;
  const oauth = readJson(path.join(directory, '.credentials.json'))?.claudeAiOauth;
  return askLogin(home) ?? Boolean(oauth?.accessToken);
}

/**
 * 연결된 에이전트. `claude` 는 연결됐으면 시험 질문에 쓸 집(`{ home }`), 아니면 null.
 */
export async function findConnectedAgents() {
  const homeDirectory = os.homedir();
  const defaultHome = readEnvValue('CLAUDE_CONFIG_DIR') ?? null;
  const homes = listClaudeHomes(defaultHome, await readRegisteredClaudeHomes(homeDirectory), homeDirectory);
  const home = CLAUDE_TOKEN_NAMES.some((name) => readEnvValue(name))
    ? defaultHome
    : homes.find((candidate) => isClaudeHomeConnected(candidate));
  return { codex: isCodexConnected(homeDirectory), claude: home === undefined ? null : { home } };
}

/** Claude 를 앱과 같은 로그인으로 띄울 환경. `.env` 에만 있는 키도 넘긴다. */
export function buildClaudeEnvironment(home) {
  const environment = { ...process.env };
  for (const name of CLAUDE_TOKEN_NAMES) {
    const value = readEnvValue(name);
    if (value) environment[name] = value;
  }
  if (home) environment.CLAUDE_CONFIG_DIR = home;
  return environment;
}
