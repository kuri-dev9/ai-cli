#!/usr/bin/env node
// 에이전트 SDK(Codex·Claude)를 최신으로 따라가게 한다.
//
//   node scripts/agent-sdk-update.mjs check   새 버전이 있는지 보고 .run/agent-sdk-update.json 에 적는다
//   node scripts/agent-sdk-update.mjs apply   새 버전을 설치하고 검사한다. 실패하면 원래대로 되돌린다
//
// 검사는 타입 검사, 서버 테스트, 그리고 실제 호출 확인(agent-sdk-smoke.mjs)이다.
//
// 새 모델은 SDK 를 올려야 쓸 수 있다. 예전 SDK 는 새 모델의 맥락 크기 같은
// 정보를 몰라서, 버전이 고정돼 있으면 새 모델이 나와도 제대로 돌지 않는다.
//
// 돌고 있는 서버 밑에서 node_modules 를 바꾸면 실행 중인 턴이 깨질 수 있다.
// 그래서 확인(check)은 watchdog 이 하루에 한 번 하고, 설치(apply)는 사용자가
// 서버를 재시작할 때 run.sh 가 한다. 화면은 check 결과를 보고 재시작을 권한다.
//
// apply 는 package.json 과 package-lock.json 을 고친 채로 남긴다. 커밋은 사람이 한다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_FILE = path.join(PROJECT_ROOT, '.run', 'agent-sdk-update.json');
const MANIFEST_FILES = ['package.json', 'package-lock.json'];
/** 검사가 실패했을 때의 전체 출력. 재시작 화면에는 몇 줄만 보이고 빌드 로그는 빌드가 덮어쓴다. */
const FAILURE_LOG = path.join(PROJECT_ROOT, 'logs', 'agent-sdk-update-failure.log');
/**
 * 한 번 실패하면 한 번 더 돌려 보는 검사. 서버 테스트는 실제 Codex 실행 파일을 띄우는 것도
 * 있어, 재시작 중처럼 바쁠 때 가끔 실패한다. 그 한 번 때문에 업데이트가 매번 되돌려졌다.
 * 두 번 다 실패하면 진짜 실패로 본다.
 */
const RETRIED_COMMANDS = new Set(['npm test']);

/** 따라갈 패키지. 같은 줄의 패키지는 버전이 맞물려 있어 함께 올린다. */
const TRACKED_PACKAGES = ['@openai/codex', '@openai/codex-sdk', '@anthropic-ai/claude-agent-sdk'];

/**
 * 새 버전을 넣고 나서 돌리는 검사. 하나라도 실패하면 되돌린다. 마지막 것은
 * Claude·Codex 에 실제로 짧은 질문을 보낸다 — 테스트는 SDK 를 가짜로 바꿔 돌려서
 * SDK 와 실행 파일이 맞지 않는 문제를 잡지 못한다.
 */
const VERIFY_COMMANDS = [
  ['npm', ['run', 'typecheck']],
  ['npm', ['test']],
  ['node', ['scripts/agent-sdk-smoke.mjs']],
];

function log(message) {
  console.log(`[agent-sdk-update] ${message}`);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: PROJECT_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

/** 실패한 테스트 이름과 그 바로 아래 오류 한 줄. 같은 것은 한 번만. */
function listFailures(error) {
  const lines = [error.stdout, error.stderr].filter(Boolean).join('\n').split('\n');
  const failures = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!/^\s*(?:✖|not ok|error TS)/u.test(line) || /failing tests/u.test(line)) continue;
    const next = (lines[index + 1] ?? '').trim();
    const detail = /^(?:✖|ℹ|▶)/u.test(next) || !next ? '' : ` — ${next.slice(0, 160)}`;
    const entry = `${line.trim()}${detail}`;
    if (!failures.includes(entry)) failures.push(entry);
  }
  return failures.slice(0, 5);
}

/** 실패한 검사의 전체 출력을 파일에 덧붙인다. 남겼으면 true. */
function saveFailureOutput(label, error) {
  const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trim();
  if (!output) return false;
  try {
    fs.mkdirSync(path.dirname(FAILURE_LOG), { recursive: true });
    fs.appendFileSync(FAILURE_LOG, `\n===== ${new Date().toISOString()} ${label} =====\n${output}\n`);
    return true;
  } catch {
    return false;
  }
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function installedVersion(name) {
  try {
    return readJson(path.join(PROJECT_ROOT, 'node_modules', name, 'package.json')).version;
  } catch {
    return null;
  }
}

function latestVersion(name) {
  return run('npm', ['view', name, 'version'], { timeout: 60_000 }).trim();
}

/** 앞이 더 새로우면 양수. 숫자 부분만 비교한다. */
export function compareVersions(left, right) {
  const leftParts = left.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const rightParts = right.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function findUpdates() {
  const updates = [];
  for (const name of TRACKED_PACKAGES) {
    const installed = installedVersion(name);
    const latest = latestVersion(name);
    if (!installed || compareVersions(latest, installed) > 0) {
      updates.push({ name, installed, latest });
    }
  }
  return updates;
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

function readState() {
  try {
    return readJson(STATE_FILE);
  } catch {
    return {};
  }
}

/** package.json 에 적힌 모양을 따른다. `^` 로 적힌 것은 `^` 로, 고정된 것은 고정으로. */
function installSpecs(updates) {
  const manifest = readJson(path.join(PROJECT_ROOT, 'package.json'));
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  const exact = [];
  const ranged = [];
  for (const { name, latest } of updates) {
    if (String(declared[name] ?? '').startsWith('^')) {
      ranged.push(`${name}@^${latest}`);
    } else {
      exact.push(`${name}@${latest}`);
    }
  }
  return { exact, ranged };
}

function check() {
  const updates = findUpdates();
  const previous = readState();
  writeState({ ...previous, checkedAt: new Date().toISOString(), updates });
  log(updates.length === 0
    ? '모두 최신입니다'
    : `새 버전이 있습니다: ${updates.map((update) => `${update.name} ${update.installed} → ${update.latest}`).join(', ')}`);
}

function apply() {
  const updates = findUpdates();
  if (updates.length === 0) {
    writeState({ ...readState(), checkedAt: new Date().toISOString(), updates: [] });
    log('모두 최신입니다');
    return;
  }

  const summary = updates.map((update) => `${update.name} ${update.installed} → ${update.latest}`).join(', ');
  log(`설치합니다: ${summary}`);
  const backups = Object.fromEntries(MANIFEST_FILES.map((file) => [file, fs.readFileSync(path.join(PROJECT_ROOT, file), 'utf8')]));
  const restore = () => {
    for (const [file, content] of Object.entries(backups)) {
      fs.writeFileSync(path.join(PROJECT_ROOT, file), content);
    }
    run('npm', ['install', '--no-audit', '--no-fund']);
  };

  try {
    const { exact, ranged } = installSpecs(updates);
    if (exact.length > 0) run('npm', ['install', '--save-exact', '--no-audit', '--no-fund', ...exact]);
    if (ranged.length > 0) run('npm', ['install', '--no-audit', '--no-fund', ...ranged]);
    for (const [command, args] of VERIFY_COMMANDS) {
      const label = `${command} ${args.join(' ')}`;
      log(`검사: ${label}`);
      try {
        run(command, args, { maxBuffer: 64 * 1024 * 1024 });
      } catch (error) {
        if (!RETRIED_COMMANDS.has(label)) throw error;
        saveFailureOutput(label, error);
        for (const failure of listFailures(error)) log(`  실패: ${failure}`);
        log(`한 번 더 돌려 봅니다(간헐 실패인지 확인): ${label}`);
        run(command, args, { maxBuffer: 64 * 1024 * 1024 });
        log('다시 돌리니 통과했습니다. 간헐 실패로 보고 계속합니다');
      }
    }
  } catch (error) {
    const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trim().split('\n').slice(-20).join('\n');
    log(`실패해서 원래 버전으로 되돌립니다: ${error.message.split('\n')[0]}`);
    // 재시작 화면에는 `[agent-sdk-update]` 줄만 보인다. 무엇이 실패했는지는 거기에 적는다.
    for (const failure of listFailures(error)) log(`  실패: ${failure}`);
    if (saveFailureOutput('마지막 검사', error)) log(`  전체 출력: ${path.relative(PROJECT_ROOT, FAILURE_LOG)}`);
    if (output) console.error(output);
    restore();
    writeState({
      checkedAt: new Date().toISOString(),
      updates,
      failed: { at: new Date().toISOString(), summary, reason: error.message.split('\n')[0] },
    });
    return;
  }

  writeState({ checkedAt: new Date().toISOString(), updates: [], applied: { at: new Date().toISOString(), summary } });
  log(`적용했습니다: ${summary}. package.json·package-lock.json 은 커밋하지 않은 채로 남겨 둡니다`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] ?? 'check';
  try {
    if (mode === 'check') check();
    else if (mode === 'apply') apply();
    else {
      console.error(`agent-sdk-update: 모르는 명령 "${mode}" (check 또는 apply)`);
      process.exit(64);
    }
  } catch (error) {
    // 확인·설치가 실패해도 서버 기동을 막지 않는다.
    log(`건너뜁니다: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  }
}
