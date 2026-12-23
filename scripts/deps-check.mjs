#!/usr/bin/env node
/**
 * 설치된 라이브러리가 package-lock.json 과 맞는지 본다. ac.sh 가 빌드하기 전에 부른다.
 *
 *   node scripts/deps-check.mjs [프로젝트 폴더]
 *
 * 종료 코드: 0 맞음, 1 설치가 필요함, 2 package-lock.json 을 읽을 수 없음
 *
 * 파일 시각은 보지 않는다. 우리 버전만 올려도 package-lock.json 이 새로 써져서,
 * 시각으로 보면 재시작할 때마다 필요 없는 설치를 하게 된다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_LISTED = 5;

const projectRoot = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));

function readPackages(file) {
  return JSON.parse(fs.readFileSync(path.join(projectRoot, file), 'utf8')).packages ?? {};
}

let wanted;
try {
  wanted = readPackages('package-lock.json');
} catch (error) {
  console.log(error.message.split('\n')[0]);
  process.exit(2);
}

let installed = {};
try {
  // npm 이 설치를 마칠 때마다 실제로 넣은 것을 적어 두는 파일이다.
  installed = readPackages('node_modules/.package-lock.json');
} catch {
  // 없거나 깨졌으면 아무것도 설치되지 않은 것으로 본다.
}

const differences = [];
for (const [location, { version, link, optional, devOptional, peer }] of Object.entries(wanted)) {
  if (!location || link) continue;
  const current = installed[location]?.version;
  if (current === version) continue;
  // 다른 OS 용 실행 파일처럼 이 컴퓨터에 없어도 되는 것은 넘어간다.
  if (!current && (optional || devOptional || peer)) continue;
  const name = location.slice(location.lastIndexOf('node_modules/') + 'node_modules/'.length);
  differences.push(current ? `${name} ${current} → ${version}` : `${name} ${version} (새로 설치)`);
}

if (differences.length > 0) {
  const rest = differences.length - MAX_LISTED;
  console.log(differences.slice(0, MAX_LISTED).join(', ') + (rest > 0 ? ` 외 ${rest}개` : ''));
  process.exit(1);
}
