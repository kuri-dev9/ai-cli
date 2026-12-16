#!/usr/bin/env node
// 프로젝트·대화·그룹 잠금을 서버 컴퓨터에서 보고 없앤다. `./ac.sh locks`, `./ac.sh unlock` 이 부른다.
//
//   node scripts/project-locks.mjs list              걸린 잠금을 번호와 함께 보인다
//   node scripts/project-locks.mjs remove <번호|all>  그 잠금을 없앤다. 비밀번호는 묻지 않는다
//
// 화면에는 잠금을 없애는 길이 없다. 비밀번호를 잊었을 때도 여기서 없애고 다시 건다.
// 서버가 켜져 있어도 된다. 서버는 요청마다 저장된 값을 다시 보므로 재시작하지 않아도 풀린다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 서버의 project-locks 모듈이 쓰는 `app_config` 키. */
const CONFIG_KEY = 'project_locks';
const KIND_LABELS = { project: '프로젝트', session: '세션', group: '그룹' };

/** 서버와 같은 차례로 찾는다: 환경 변수, `.env`, 기본 위치. */
function databasePath() {
  if (process.env.DATABASE_PATH) return process.env.DATABASE_PATH;
  try {
    const line = fs.readFileSync(path.join(PROJECT_ROOT, '.env'), 'utf8').match(/^\s*DATABASE_PATH=(.*)$/m);
    const value = line?.[1].trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value) return value;
  } catch {
    // .env 가 없으면 기본 위치를 쓴다.
  }
  return path.join(os.homedir(), '.cloudcli', 'auth.db');
}

function readState(db) {
  const row = db.prepare('SELECT value FROM app_config WHERE key = ?').get(CONFIG_KEY);
  const state = row ? JSON.parse(row.value) : {};
  // 예전 형식은 비밀번호 하나에 잠금 이름만 배열로 적었다.
  const locks = Array.isArray(state.locks)
    ? Object.fromEntries(state.locks.map((key) => [key, state.passwordHash]))
    : state.locks ?? {};
  return { locks, grants: state.grants ?? {} };
}

/** 잠금이 무엇에 걸렸는지. 이미 지워진 것이면 번호(id)를 보인다. */
function describe(db, key) {
  const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  let name = '';
  if (kind === 'project') {
    const row = db.prepare('SELECT custom_project_name AS name, project_path AS path FROM projects WHERE project_id = ?').get(id);
    name = row ? `${row.name || path.basename(row.path)}  (${row.path})` : '';
  } else if (kind === 'session') {
    const row = db.prepare('SELECT custom_name AS name, project_path AS path FROM sessions WHERE session_id = ?').get(id);
    name = row ? `${row.name || id}  (${row.path ?? ''})` : '';
  } else if (kind === 'group') {
    const rows = db.prepare("SELECT preference_value AS value FROM user_preferences WHERE preference_key = 'projectGroups'").all();
    name = rows.flatMap((row) => JSON.parse(row.value).groups ?? []).find((group) => group.id === id)?.name ?? '';
  }
  return `${KIND_LABELS[kind] ?? kind}  ${name || `(지워짐: ${id})`}`;
}

function main() {
  const [command, target] = process.argv.slice(2);
  const file = databasePath();
  if (!fs.existsSync(file)) throw new Error(`데이터베이스가 없습니다: ${file}`);
  const db = new Database(file);
  // 서버가 쓰는 중이면 잠깐 기다린다.
  db.pragma('busy_timeout = 5000');

  if (command === 'list') {
    const keys = Object.keys(readState(db).locks);
    if (keys.length === 0) console.log('  걸린 잠금이 없습니다');
    keys.forEach((key, index) => console.log(`  ${index + 1}. ${describe(db, key)}`));
    // 걸린 것이 없으면 ac.sh 가 번호를 묻지 않고 끝낸다.
    return keys.length === 0 ? 3 : 0;
  }

  if (command === 'remove') {
    const removed = db.transaction(() => {
      const { locks, grants } = readState(db);
      const keys = Object.keys(locks);
      const chosen = target === 'all' ? keys : /^\d+$/.test(target ?? '') ? keys.slice(Number(target) - 1, Number(target)) : [];
      if (Number(target) === 0 || chosen.length === 0) return [];
      const keep = (key) => !chosen.includes(key);
      const next = {
        locks: Object.fromEntries(Object.entries(locks).filter(([key]) => keep(key))),
        grants: Object.fromEntries(Object.entries(grants)
          .map(([device, opened]) => [device, opened.filter(keep)])
          .filter(([, opened]) => opened.length > 0)),
      };
      db.prepare('UPDATE app_config SET value = ? WHERE key = ?').run(JSON.stringify(next), CONFIG_KEY);
      return chosen;
    }).immediate();
    if (removed.length === 0) throw new Error(`그런 잠금이 없습니다: ${target ?? ''}`);
    removed.forEach((key) => console.log(`  없앴습니다: ${describe(db, key)}`));
    return 0;
  }

  throw new Error('쓰는 법: project-locks.mjs list | remove <번호|all>');
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`  ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
