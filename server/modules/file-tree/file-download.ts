import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import type { Response } from 'express';
import JSZip from 'jszip';

import type { FileTreeDownloadTarget } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/** 폴더를 zip 으로 받을 때 빼는 것. 다시 만들 수 있고 대개 아주 크다. */
const SKIPPED_FOLDERS = new Set(['node_modules', '.git', '.venv', '__pycache__', '.next', 'dist']);
/** 한 번에 묶는 폴더의 상한. 넘으면 일부만 담지 않고 처음부터 거절한다. */
export const FOLDER_DOWNLOAD_LIMITS = { maximumFiles: 5_000, maximumBytes: 1024 * 1024 * 1024 };

type FolderEntry = { absolutePath: string; relativePath: string };

async function collectFolder(root: string): Promise<FolderEntry[]> {
  const entries: FolderEntry[] = [];
  let totalBytes = 0;
  const walk = async (folder: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const absolutePath = path.join(folder, entry.name);
      // 링크는 따라가지 않는다. 폴더 밖(`/etc` 등)을 묶어 내보내지 않게 한다.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!SKIPPED_FOLDERS.has(entry.name)) await walk(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;
      totalBytes += (await stat(absolutePath)).size;
      entries.push({ absolutePath, relativePath: path.relative(root, absolutePath).split(path.sep).join('/') });
      if (entries.length > FOLDER_DOWNLOAD_LIMITS.maximumFiles || totalBytes > FOLDER_DOWNLOAD_LIMITS.maximumBytes) {
        throw new AppError('폴더가 너무 커서 한 번에 받을 수 없습니다 (파일 5000개, 1GB 까지)', {
          code: 'FOLDER_TOO_LARGE',
          statusCode: 413,
        });
      }
    }
  };
  await walk(root);
  return entries;
}

/** 브라우저가 한글 이름 그대로 저장하도록 두 가지 형식으로 적는다. */
function attachmentHeader(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/gu, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * Used by the File Tree routes: 파일은 그대로, 폴더는 zip 으로 묶어 내려보낸다. 다른 PC 에서
 * 붙었을 때 그 PC 로 받아 가는 길이다. 파일 내용은 쌓지 않고 흘려 보낸다.
 */
export async function sendDownload(response: Response, target: FileTreeDownloadTarget): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  if (!target.isDirectory) {
    const { size } = await stat(target.path);
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Disposition', attachmentHeader(target.name));
    response.setHeader('Content-Length', String(size));
    await pipeToResponse(createReadStream(target.path), response);
    return;
  }

  const entries = await collectFolder(target.path);
  const zip = new JSZip();
  for (const entry of entries) {
    // 파일을 열어 두기만 하고, 묶을 차례가 오면 읽는다.
    zip.file(entry.relativePath, createReadStream(entry.absolutePath));
  }
  response.setHeader('Content-Type', 'application/zip');
  response.setHeader('Content-Disposition', attachmentHeader(`${target.name}.zip`));
  await pipeToResponse(zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE' }), response);
}

function pipeToResponse(stream: NodeJS.ReadableStream, response: Response): Promise<void> {
  return new Promise((resolve) => {
    stream.on('error', () => {
      // 이미 보내기 시작했으면 끊어서 받던 파일이 온전한 것처럼 남지 않게 한다.
      response.destroy();
      resolve();
    });
    response.on('close', resolve);
    stream.pipe(response);
  });
}
