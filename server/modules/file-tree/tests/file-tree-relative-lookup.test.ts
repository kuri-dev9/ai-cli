import assert from 'node:assert/strict';
import fs, { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createFileTreeService } from '@/modules/file-tree/file-tree.service.js';
import type { FileTreeFileSystem } from '@/shared/types.js';

/**
 * 채팅에 나온 상대 경로가 프로젝트 루트 기준으로 없을 때, 에이전트가 실제로
 * 일한 하위·상위 폴더에서 그 파일을 찾아 여는지 본다. 실제 디스크에 만든 트리로 확인한다.
 */

const realFileSystem = {
  access: (candidatePath: string) => fsPromises.access(candidatePath),
  stat: (candidatePath: string) => fsPromises.stat(candidatePath),
  lstat: (candidatePath: string) => fsPromises.lstat(candidatePath),
  openDirectory: async function* (directoryPath: string) {
    yield* await fsPromises.opendir(directoryPath);
  },
  realpath: (candidatePath: string) => fsPromises.realpath(candidatePath),
  readTextFile: (filePath: string) => fsPromises.readFile(filePath, 'utf8'),
  createReadStream: (filePath: string, options?: { start?: number; end?: number }) => fs.createReadStream(filePath, options),
} as unknown as FileTreeFileSystem;

async function createWorkspace() {
  const workspaceRoot = await fsPromises.realpath(await fsPromises.mkdtemp(path.join(os.tmpdir(), 'file-tree-lookup-')));
  const write = async (relativePath: string, content: string) => {
    const target = path.join(workspaceRoot, relativePath);
    await fsPromises.mkdir(path.dirname(target), { recursive: true });
    await fsPromises.writeFile(target, content, 'utf8');
  };
  const createService = (projectRoot: string) => createFileTreeService({
    fileSystem: realFileSystem,
    projects: { getProjectPathById: async () => projectRoot },
    workspace: {
      rootPath: workspaceRoot,
      homePath: workspaceRoot,
      validatePath: async (candidatePath) => ({ valid: true, resolvedPath: candidatePath }),
    },
    resolveMimeType: () => 'text/plain',
    fileSystemConcurrency: 4,
    logger: { error: () => undefined },
  });
  return { workspaceRoot, write, createService, cleanup: () => fsPromises.rm(workspaceRoot, { recursive: true, force: true }) };
}

test('프로젝트 루트에 없으면 에이전트가 일한 하위 폴더에서 찾는다', async () => {
  const workspace = await createWorkspace();
  try {
    await workspace.write('kpi/app/docs/kr/manual/guide.md', '본문');
    const service = workspace.createService(path.join(workspace.workspaceRoot, 'kpi'));

    const result = await service.readTextFile('project-1', 'docs/kr/manual/guide.md');
    assert.equal(result.content, '본문');
    assert.equal(result.path, path.join(workspace.workspaceRoot, 'kpi/app/docs/kr/manual/guide.md'));
  } finally {
    await workspace.cleanup();
  }
});

test('하위에도 없으면 워크스페이스 루트까지 위로 올라가며 찾는다', async () => {
  const workspace = await createWorkspace();
  try {
    await workspace.write('proj/docs/notes.md', '위에 있음');
    const service = workspace.createService(path.join(workspace.workspaceRoot, 'proj/kpi'));
    await fsPromises.mkdir(path.join(workspace.workspaceRoot, 'proj/kpi'), { recursive: true });

    const result = await service.readTextFile('project-1', 'docs/notes.md');
    assert.equal(result.content, '위에 있음');
  } finally {
    await workspace.cleanup();
  }
});

test('루트에 있으면 그대로 열고, 어디에도 없으면 404 이며, node_modules 안은 뒤지지 않는다', async () => {
  const workspace = await createWorkspace();
  try {
    await workspace.write('kpi/README.md', '루트');
    await workspace.write('kpi/sub/README.md', '하위');
    await workspace.write('kpi/node_modules/pkg/only-here.md', '무시');
    const service = workspace.createService(path.join(workspace.workspaceRoot, 'kpi'));

    assert.equal((await service.readTextFile('project-1', 'README.md')).content, '루트');
    await assert.rejects(() => service.readTextFile('project-1', 'missing.md'), { statusCode: 404 });
    await assert.rejects(() => service.readTextFile('project-1', 'pkg/only-here.md'), { statusCode: 404 });
  } finally {
    await workspace.cleanup();
  }
});

test('프로젝트 밖의 절대 경로는 워크스페이스 안이면 열고, 상대 경로로 밖에 나가는 것은 막는다', async () => {
  const workspace = await createWorkspace();
  try {
    await workspace.write('probe_docs/README.md', '프로젝트');
    await workspace.write('cr_docs/out.md', '옆 폴더');
    const service = workspace.createService(path.join(workspace.workspaceRoot, 'probe_docs'));

    const outside = path.join(workspace.workspaceRoot, 'cr_docs/out.md');
    const result = await service.readTextFile('project-1', outside);
    assert.equal(result.content, '옆 폴더');
    assert.equal(result.path, outside);
    await assert.rejects(() => service.readTextFile('project-1', '../cr_docs/out.md'), { statusCode: 403 });
  } finally {
    await workspace.cleanup();
  }
});

test('워크스페이스 밖의 절대 경로는 403 이다', async () => {
  const workspace = await createWorkspace();
  try {
    await workspace.write('kpi/README.md', '루트');
    const service = createFileTreeService({
      fileSystem: realFileSystem,
      projects: { getProjectPathById: async () => path.join(workspace.workspaceRoot, 'kpi') },
      workspace: {
        rootPath: workspace.workspaceRoot,
        validatePath: async () => ({ valid: false, error: 'outside' }),
      },
      resolveMimeType: () => 'text/plain',
      fileSystemConcurrency: 4,
      logger: { error: () => undefined },
    });

    await assert.rejects(() => service.readTextFile('project-1', '/etc/hosts'), { statusCode: 403 });
  } finally {
    await workspace.cleanup();
  }
});

test('`~/` 로 시작하는 경로는 홈 폴더 기준으로 연다', async () => {
  const workspace = await createWorkspace();
  try {
    await workspace.write('proj/kingdom/README.md', '프로젝트');
    await workspace.write('proj/kingdom/build/art-kit/주문서_유닛.md', '주문서');
    const service = workspace.createService(path.join(workspace.workspaceRoot, 'proj/kingdom'));

    const result = await service.readTextFile('project-1', '~/proj/kingdom/build/art-kit/주문서_유닛.md');
    assert.equal(result.content, '주문서');
    assert.equal(result.path, path.join(workspace.workspaceRoot, 'proj/kingdom/build/art-kit/주문서_유닛.md'));
  } finally {
    await workspace.cleanup();
  }
});
