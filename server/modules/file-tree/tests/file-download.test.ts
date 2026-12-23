import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import JSZip from 'jszip';

import { sendDownload } from '@/modules/file-tree/file-download.js';
import type { FileTreeDownloadTarget } from '@/shared/types.js';

async function withServer(target: FileTreeDownloadTarget, run: (url: string) => Promise<void>) {
  const app = express();
  app.get('/download', (_request, response) => { void sendDownload(response, target); });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/download`);
  } finally {
    server.close();
  }
}

test('파일은 이름을 붙여 그대로, 폴더는 링크·node_modules 를 빼고 zip 으로 보낸다', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'file-download-'));
  try {
    const folder = path.join(root, '결과');
    await mkdir(path.join(folder, 'sub'), { recursive: true });
    await mkdir(path.join(folder, 'node_modules'));
    await writeFile(path.join(folder, 'a.txt'), 'hello');
    await writeFile(path.join(folder, 'sub', 'b.bin'), Buffer.alloc(1000, 7));
    await writeFile(path.join(folder, 'node_modules', 'x.js'), 'x');
    await writeFile(path.join(root, 'secret.txt'), 'no');
    await symlink(path.join(root, 'secret.txt'), path.join(folder, 'link.txt'));

    await withServer({ path: path.join(folder, 'a.txt'), name: 'a.txt', isDirectory: false }, async (url) => {
      const response = await fetch(url);
      assert.equal(await response.text(), 'hello');
      assert.match(response.headers.get('content-disposition') ?? '', /^attachment; filename="a\.txt"/u);
    });

    await withServer({ path: folder, name: '결과', isDirectory: true }, async (url) => {
      const response = await fetch(url);
      assert.equal(response.headers.get('content-type'), 'application/zip');
      assert.match(response.headers.get('content-disposition') ?? '', /filename\*=UTF-8''%EA%B2%B0%EA%B3%BC\.zip$/u);
      const zip = await JSZip.loadAsync(await response.arrayBuffer());
      assert.deepEqual(Object.keys(zip.files).filter((name) => !zip.files[name].dir).sort(), ['a.txt', 'sub/b.bin']);
      assert.equal((await zip.file('sub/b.bin')!.async('nodebuffer')).length, 1000);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
