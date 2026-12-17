#!/usr/bin/env node
// 에이전트 SDK(Codex·Claude)를 최신으로 따라가게 한다. 이 컴퓨터에 연결된 것만 본다.
//
//   node scripts/agent-sdk-update.mjs check               새 버전이 있는지 보고 .run/agent-sdk-update.json 에 적는다
//   node scripts/agent-sdk-update.mjs apply [패키지...]    새 버전을 설치하고 검사한다. 실패하면 원래대로 되돌린다
//   node scripts/agent-sdk-update.mjs skip <패키지@버전>...  그 버전은 더 알리지 않는다. 더 새 버전이 나오면 다시 알린다
//   node scripts/agent-sdk-update.mjs running             설치가 돌고 있으면 종료 코드 0, 아니면 1
//
// 검사는 타입 검사, 서버 테스트, 그리고 실제 호출 확인(agent-sdk-smoke.mjs)이다.
//
// 새 모델은 SDK 를 올려야 쓸 수 있다. 예전 SDK 는 새 모델의 맥락 크기 같은
// 정보를 몰라서, 버전이 고정돼 있으면 새 모델이 나와도 제대로 돌지 않는다.
//
// 확인(check)은 watchdog 이 하루에 한 번 하고, 설치(apply)와 건너뛰기(skip)는 사용자가
// 사이드바의 새 버전 상자에서 누를 때 서버가 부른다. 재시작은 설치를 하지 않는다.
// 돌고 있는 서버는 이미 읽은 SDK 코드를 계속 쓰므로, 설치한 뒤 재시작해야 온전히 바뀐다.
//
// apply 는 package.json 과 package-lock.json 을 고친 채로 남긴다. 커밋은 사람이 한다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findConnectedAgents } from './agent-connections.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_FILE = path.join(PROJECT_ROOT, '.run', 'agent-sdk-update.json');
const MANIFEST_FILES = ['package.json', 'package-lock.json'];
/** 검사가 실패했을 때의 전체 출력. 화면에는 이유 한 줄만 보인다. */
const FAILURE_LOG = path.join(PROJECT_ROOT, 'logs', 'agent-sdk-update-failure.log');
/**
 * 한 번 실패하면 한 번 더 돌려 보는 검사. 서버 테스트는 실제 Codex 실행 파일을 띄우는 것도
 * 있어, 컴퓨터가 바쁠 때 가끔 실패한다. 그 한 번 때문에 업데이트가 매번 되돌려졌다.
 * 두 번 다 실패하면 진짜 실패로 본다.
 */
const RETRIED_COMMANDS = new Set(['npm test']);

/** 따라갈 패키지. 같은 묶음의 패키지는 버전이 맞물려 있어 함께 올린다. */
const PACKAGE_GROUPS = [
  ['@openai/codex', '@openai/codex-sdk'],
  ['@anthropic-ai/claude-agent-sdk'],
];
/** 연결된 에이전트의 패키지만 고른다. `connected` 는 `findConnectedAgents` 의 결과다. */
export function listConnectedPackages(connected) {
  return PACKAGE_GROUPS.filter(([name]) => (name.startsWith('@openai/') ? connected.codex : connected.claude)).flat();
}

/** 설치 기록이 남아 있어도 이보다 오래됐으면 끊긴 것으로 본다. 프로세스 번호는 다시 쓰인다. */
const RUNNING_LIMIT_MS = 60 * 60 * 1000;

/**
 * 새 버전을 넣고 나서 돌리는 검사. 하나라도 실패하면 되돌린다. 마지막 것은
 * Claude·Codex 에 실제로 짧은 질문을 보낸다 — 테스트는 SDK 를 가짜로 바꿔 돌려서
 * SDK 와 실행 파일이 맞지 않는 문제를 잡지 못한다.
 */
const VERIFY_COMMANDS = [
  { step: 'typecheck', command: 'npm', args: ['run', 'typecheck'] },
  { step: 'test', command: 'npm', args: ['test'] },
  { step: 'smoke', command: 'node', args: ['scripts/agent-sdk-smoke.mjs'] },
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

/** 캐시에 남은 예전 목록을 쓰면 방금 올라온 실행 파일 패키지를 없는 것으로 본다. */
function viewPackage(spec, ...fields) {
  const output = run('npm', ['view', spec, ...fields, '--json', '--prefer-online'], { timeout: 60_000 }).trim();
  return output ? JSON.parse(output) : undefined;
}

function isPublished(spec) {
  try {
    return viewPackage(spec, 'version') !== undefined;
  } catch (error) {
    // 없는 버전만 "아직" 이다. 네트워크 오류까지 그렇게 보면 확인 실패가 최신으로 보인다.
    if (/E404|ETARGET/u.test(`${error.stdout ?? ''}${error.stderr ?? ''}`)) return false;
    throw error;
  }
}

/**
 * 이 컴퓨터용 실행 파일이 든 패키지. SDK 는 운영체제별 실행 파일을 optionalDependencies 로
 * 따로 올린다. 없으면(그런 구성이 아니면) null.
 */
export function findPlatformPackage(optionalDependencies, platform = process.platform, arch = process.arch) {
  const entry = Object.entries(optionalDependencies ?? {}).find(([name]) => name.endsWith(`-${platform}-${arch}`));
  if (!entry) return null;
  const [name, range] = entry;
  return { name, spec: range.startsWith('npm:') ? range.slice('npm:'.length) : `${name}@${range}` };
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

/**
 * 지금 설치할 수 있는 새 버전. Codex 는 본체를 먼저 올리고 운영체제별 실행 파일을 5분쯤
 * 뒤에 올리는데, npm 은 빠진 optional 패키지를 조용히 넘겨서 그 사이에 설치하면 실행
 * 파일 없는 Codex 가 된다. 그래서 묶음 전체가 준비된 것만 새 버전으로 친다.
 */
function findUpdates(wantedNames) {
  const updates = [];
  for (const group of PACKAGE_GROUPS) {
    if (wantedNames && !group.some((name) => wantedNames.includes(name))) continue;
    const packages = group.map((name) => {
      const { version, optionalDependencies } = viewPackage(`${name}@latest`, 'name', 'version', 'optionalDependencies');
      return { name, installed: installedVersion(name), latest: version, binary: findPlatformPackage(optionalDependencies) };
    });
    const outdated = packages.filter(({ installed, latest }) => !installed || compareVersions(latest, installed) > 0);
    if (outdated.length === 0) continue;
    const notReady = new Set(packages.map(({ latest }) => latest)).size > 1
      || packages.some(({ binary }) => binary && !isPublished(binary.spec));
    if (notReady) {
      log(`아직 배포가 덜 끝나 다음 확인으로 미룹니다: ${packages.map(({ name, latest }) => `${name} ${latest}`).join(', ')}`);
      continue;
    }
    updates.push(...outdated);
  }
  return updates;
}

/** 서버가 언제 읽어도 반쯤 쓰인 파일을 보지 않도록 통째로 바꿔치기한다. */
function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const temporaryFile = `${STATE_FILE}.${process.pid}`;
  fs.writeFileSync(temporaryFile, `${JSON.stringify(state, null, 2)}\n`);
  fs.renameSync(temporaryFile, STATE_FILE);
}

/** 설치 중에 건너뛰기가 들어올 수 있어, 쓰기 직전에 다시 읽고 필요한 칸만 바꾼다. */
function patchState(patch) {
  writeState({ ...readState(), ...patch });
}

const toStateUpdates = (updates) => updates.map(({ name, installed, latest }) => ({ name, installed, latest }));

/** 패키지별 기록(`failed`·`applied`·`skipped`)에서 이름 몇 개를 뺀다. */
const withoutNames = (record, names) => Object.fromEntries(
  Object.entries(record && typeof record === 'object' ? record : {})
    // 예전 형식(`{ at, summary }`)의 칸은 패키지 이름이 아니므로 여기서 떨어져 나간다.
    .filter(([name]) => PACKAGE_GROUPS.flat().includes(name) && !names.includes(name)),
);

function isRunning(state = readState()) {
  const { running } = state;
  if (!running?.pid || Date.now() - Date.parse(running.at) > RUNNING_LIMIT_MS) return false;
  try {
    process.kill(running.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readState() {
  try {
    return readJson(STATE_FILE);
  } catch {
    return {};
  }
}

/**
 * package.json 의 버전을 바꾼다. `^` 로 적힌 것은 `^` 로, 고정된 것은 고정으로 둔다.
 * 패키지마다 `npm install <이름>` 을 따로 돌리면 Codex 본체만 새 버전이고 SDK 는 예전
 * 본체를 따로 물고 있는 중간 상태를 거치므로, 먼저 다 적고 한 번에 설치한다.
 */
export function bumpManifest(manifest, updates) {
  const next = structuredClone(manifest);
  for (const { name, latest } of updates) {
    const section = next.devDependencies?.[name] !== undefined ? 'devDependencies' : 'dependencies';
    const declared = String(next[section]?.[name] ?? '');
    next[section] = { ...next[section], [name]: `${declared.startsWith('^') ? '^' : ''}${latest}` };
  }
  return next;
}

function npmInstall() {
  run('npm', ['install', '--prefer-online', '--no-audit', '--no-fund'], {
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, OPENUI_TELEMETRY_DISABLED: '1' },
  });
}

/** npm 은 실행 파일 패키지를 못 받아도 성공으로 끝난다. 몇 분짜리 검사 전에 바로 본다. */
function assertInstalled(updates) {
  for (const { name, latest, binary } of updates) {
    if (installedVersion(name) !== latest) throw new Error(`${name} ${latest} 이(가) 설치되지 않았습니다`);
    if (binary && !installedVersion(binary.name)) {
      throw new Error(`이 컴퓨터용 실행 파일(${binary.name})이 설치되지 않았습니다`);
    }
  }
}

function runVerification({ command, args }) {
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

async function check() {
  // 설치 중에는 node_modules 의 버전이 확정되지 않았다. 끝나면 apply 가 결과를 적는다.
  if (isRunning()) {
    log('설치가 돌고 있어 확인을 건너뜁니다');
    return;
  }
  // 쓰지 않는 에이전트는 확인하지 않는다. 전에 적어 둔 새 버전도 여기서 지워져 화면에서 사라진다.
  const updates = findUpdates(listConnectedPackages(await findConnectedAgents()));
  patchState({ checkedAt: new Date().toISOString(), updates: toStateUpdates(updates) });
  log(updates.length === 0
    ? '설치할 새 버전이 없습니다'
    : `새 버전이 있습니다: ${updates.map((update) => `${update.name} ${update.installed} → ${update.latest}`).join(', ')}`);
}

/** 건너뛴 버전은 이름별로 하나만 둔다. 화면은 `latest` 가 이 버전과 같을 때만 감춘다. */
function skip(specs) {
  const skipped = { ...readState().skipped };
  for (const spec of specs) {
    const separator = spec.lastIndexOf('@');
    skipped[spec.slice(0, separator)] = spec.slice(separator + 1);
  }
  patchState({ skipped });
  log(`건너뜁니다: ${specs.join(', ')}`);
}

async function apply(requestedNames) {
  if (isRunning()) {
    log('이미 설치가 돌고 있습니다');
    return;
  }
  const initial = readState();
  const known = Array.isArray(initial.updates) ? initial.updates : [];
  const names = requestedNames.length > 0 ? requestedNames : listConnectedPackages(await findConnectedAgents());
  const running = { at: new Date().toISOString(), pid: process.pid, names };
  const setStep = (step) => patchState({ running: { ...running, step } });
  const failWith = (updates, reason) => {
    const at = new Date().toISOString();
    patchState({
      running: undefined,
      failed: {
        ...withoutNames(readState().failed, names),
        ...Object.fromEntries(updates.map(({ name, latest }) => [name, { latest, at, reason }])),
      },
    });
  };
  setStep('install');

  let updates;
  try {
    updates = findUpdates(names);
    // 이름을 주지 않고 전부 올릴 때만 건너뛴 버전을 뺀다. 이름을 댔으면 그 버전을 원한 것이다.
    if (requestedNames.length === 0) updates = updates.filter(({ name, latest }) => initial.skipped?.[name] !== latest);
  } catch (error) {
    failWith(known.filter(({ name }) => names.includes(name)), '새 버전을 확인하지 못했습니다');
    throw error;
  }
  const otherUpdates = known.filter(({ name }) => !names.includes(name));
  if (updates.length === 0) {
    patchState({ running: undefined, checkedAt: new Date().toISOString(), updates: otherUpdates });
    log('설치할 새 버전이 없습니다');
    return;
  }

  const summary = updates.map((update) => `${update.name} ${update.installed} → ${update.latest}`).join(', ');
  log(`설치합니다: ${summary}`);
  patchState({ updates: [...otherUpdates, ...toStateUpdates(updates)] });
  const backups = Object.fromEntries(MANIFEST_FILES.map((file) => [file, fs.readFileSync(path.join(PROJECT_ROOT, file), 'utf8')]));

  try {
    const manifestFile = path.join(PROJECT_ROOT, 'package.json');
    fs.writeFileSync(manifestFile, `${JSON.stringify(bumpManifest(readJson(manifestFile), updates), null, 2)}\n`);
    npmInstall();
    assertInstalled(updates);
    for (const verification of VERIFY_COMMANDS) {
      setStep(verification.step);
      runVerification(verification);
    }
  } catch (error) {
    const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trim().split('\n').slice(-20).join('\n');
    const [message] = error.message.split('\n');
    // 화면에 그대로 보인다. 명령이 실패한 것이면 무엇을 봐야 하는지까지 적는다.
    let reason = message.startsWith('Command failed: ')
      ? `실패한 명령: ${message.slice('Command failed: '.length)} (자세한 내용: ${path.relative(PROJECT_ROOT, FAILURE_LOG)})`
      : message;
    log(`실패해서 원래 버전으로 되돌립니다: ${message}`);
    for (const failure of listFailures(error)) log(`  실패: ${failure}`);
    if (saveFailureOutput('마지막 검사', error)) log(`  전체 출력: ${path.relative(PROJECT_ROOT, FAILURE_LOG)}`);
    if (output) console.error(output);
    setStep('restore');
    try {
      for (const [file, content] of Object.entries(backups)) fs.writeFileSync(path.join(PROJECT_ROOT, file), content);
      npmInstall();
    } catch (restoreError) {
      reason = `${reason} / 되돌리기도 실패했습니다. 프로젝트 폴더에서 npm install 을 실행해 주세요`;
      log(`되돌리기 실패: ${restoreError.message.split('\n')[0]}`);
    }
    failWith(updates, reason);
    return;
  }

  const updatedNames = updates.map(({ name }) => name);
  const at = new Date().toISOString();
  const final = readState();
  patchState({
    running: undefined,
    checkedAt: at,
    updates: otherUpdates,
    failed: withoutNames(final.failed, updatedNames),
    applied: {
      ...withoutNames(final.applied, updatedNames),
      ...Object.fromEntries(updates.map(({ name, installed, latest }) => [name, { installed, latest, at }])),
    },
  });
  log(`적용했습니다: ${summary}. package.json·package-lock.json 은 커밋하지 않은 채로 남겨 둡니다`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] ?? 'check';
  try {
    if (mode === 'check') await check();
    else if (mode === 'apply') await apply(process.argv.slice(3));
    else if (mode === 'skip') skip(process.argv.slice(3));
    else if (mode === 'running') process.exit(isRunning() ? 0 : 1);
    else {
      console.error(`agent-sdk-update: 모르는 명령 "${mode}" (check, apply, skip, running)`);
      process.exit(64);
    }
  } catch (error) {
    log(`마치지 못했습니다: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    process.exitCode = 1;
  }
}
