import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AppError } from '@/shared/utils.js';

import { getPluginDir, getPluginsDir, scanPlugins, validateManifest } from './plugin-registry.service.js';

type LinkedManifest = Record<string, unknown> & { name: string; entry: string; server?: string | null };

const badFolder = (message: string, code = 'INVALID_PLUGIN_FOLDER', statusCode = 400) =>
  new AppError(message, { code, statusCode });

const isFile = (target: string) => {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
};

const isLink = (target: string) => {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
};

/** 연결할 폴더의 manifest를 읽는다. 빌드를 대신 돌리지 않으므로 빠진 파일은 여기서 알려 준다. */
function readLinkedManifest(folder: string): LinkedManifest {
  const manifestPath = path.join(folder, 'manifest.json');
  if (!isFile(manifestPath)) throw badFolder(`이 폴더에 manifest.json이 없습니다: ${folder}`);

  let manifest: LinkedManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch {
    throw badFolder('manifest.json이 올바른 JSON이 아닙니다', 'INVALID_PLUGIN_MANIFEST');
  }
  const validation = validateManifest(manifest);
  if (!validation.valid) {
    throw badFolder(`manifest.json이 잘못되었습니다: ${validation.error}`, 'INVALID_PLUGIN_MANIFEST');
  }
  for (const file of [manifest.entry, manifest.server]) {
    if (file && !isFile(path.join(folder, file))) {
      throw badFolder(`${file} 파일이 없습니다. 플러그인 폴더에서 먼저 빌드해 주세요.`, 'PLUGIN_FILE_MISSING');
    }
  }
  return manifest;
}

/** 설치 칸에 들어온 값이 git 주소가 아니라 이 컴퓨터의 폴더 경로인지 본다. */
export function isLocalPluginPath(input: string): boolean {
  return /^~(?:[\\/]|$)/.test(input) || path.isAbsolute(input);
}

/** 폴더를 복사하지 않고 링크로 이어, 고친 내용이 그대로 플러그인에 보이게 한다. */
export async function linkPluginFolder(input: string): Promise<LinkedManifest> {
  let folder: string;
  try {
    folder = fs.realpathSync(input.startsWith('~') ? path.join(os.homedir(), input.slice(1)) : input);
  } catch {
    throw badFolder(`폴더를 찾을 수 없습니다: ${input}`, 'PLUGIN_FOLDER_NOT_FOUND', 404);
  }
  const manifest = readLinkedManifest(folder);

  if (scanPlugins().some((plugin: { name: string }) => plugin.name === manifest.name)) {
    throw badFolder(`"${manifest.name}" 플러그인이 이미 있습니다`, 'PLUGIN_ALREADY_INSTALLED', 409);
  }
  const linkPath = path.join(getPluginsDir(), manifest.name);
  // 원본 폴더를 옮기거나 지워 끊어진 링크는 화면에 보이지 않아 사용자가 치울 수 없다.
  if (isLink(linkPath)) fs.unlinkSync(linkPath);
  else if (fs.existsSync(linkPath)) {
    throw badFolder(`플러그인 폴더에 "${manifest.name}"이 이미 있습니다`, 'PLUGIN_ALREADY_INSTALLED', 409);
  }
  fs.symlinkSync(folder, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  return manifest;
}

/**
 * 등록된 프로젝트 폴더와 그 바로 아래 폴더에서 아직 없는 플러그인을 찾는다.
 * 홈 폴더 전체를 뒤지면 느리고 macOS가 폴더마다 접근 허락을 묻는다.
 */
export function findLinkablePlugins(projectPaths: string[]) {
  const seen = new Set<string>(scanPlugins().map((plugin: { name: string }) => plugin.name));
  const found: Array<{ name: string; displayName: string; description: string; path: string }> = [];
  for (const projectPath of projectPaths) {
    let children: string[] = [];
    try {
      children = fs.readdirSync(projectPath, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
        .map((entry) => path.join(projectPath, entry.name));
    } catch {
      continue;
    }
    for (const folder of [projectPath, ...children]) {
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf-8'));
      } catch {
        continue;
      }
      // manifest.json은 웹 앱이나 브라우저 확장도 쓰므로 플러그인 형식인 것만 고른다.
      if (!validateManifest(manifest).valid || seen.has(manifest.name)) continue;
      seen.add(manifest.name);
      found.push({
        name: manifest.name,
        displayName: manifest.displayName,
        description: typeof manifest.description === 'string' ? manifest.description : '',
        path: folder,
      });
    }
  }
  return found;
}

/** 연결한 플러그인의 링크 자리. 설치한 플러그인이면 null이다. */
function getLinkPath(pluginName: string): string | null {
  // manifest가 깨진 동안에는 목록에서 빠지므로 연결할 때 쓴 이름으로도 찾는다.
  const candidate = getPluginDir(pluginName) ?? path.join(getPluginsDir(), pluginName);
  return isLink(candidate) ? candidate : null;
}

/** 연결한 폴더의 manifest를 다시 읽는다. 연결한 플러그인이 아니면 null이다. */
export function readLinkedPlugin(pluginName: string): LinkedManifest | null {
  const linkPath = getLinkPath(pluginName);
  return linkPath ? readLinkedManifest(linkPath) : null;
}
