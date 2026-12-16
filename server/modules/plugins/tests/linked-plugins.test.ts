import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

// 플러그인 폴더 위치는 모듈을 읽을 때 HOME으로 정해지므로 먼저 바꿔 둔다.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linked-plugins-')));
const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
process.env.HOME = home;
process.env.USERPROFILE = home;
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(home, { recursive: true, force: true });
});

const { findLinkablePlugins, isLocalPluginPath, linkPluginFolder, readLinkedPlugin } = await import('../linked-plugins.service.js');
const { getPluginsDir, scanPlugins, uninstallPlugin } = await import('../plugin-registry.service.js');
const { getPluginPort, startPluginServer, stopPluginServer } = await import('../plugin-process.service.js');

function createFolder(folderName: string, manifest: Record<string, unknown> = {}) {
  const folder = path.join(home, 'work', folderName);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ name: folderName, displayName: folderName, entry: 'index.js', ...manifest }));
  fs.writeFileSync(path.join(folder, 'index.js'), 'export {}');
  return folder;
}

test('폴더 경로와 git 주소를 구분한다', () => {
  assert.ok(isLocalPluginPath('~/proj/a'));
  assert.ok(isLocalPluginPath(path.join(home, 'a')));
  assert.ok(!isLocalPluginPath('https://github.com/a/b'));
  assert.ok(!isLocalPluginPath('git@github.com:a/b.git'));
});

test('연결한 폴더는 고친 내용이 바로 보이고, 제거해도 원본이 남는다', async () => {
  const folder = createFolder('demo');
  await linkPluginFolder('~/work/demo');
  assert.equal(scanPlugins()[0].linkedPath, folder);
  await assert.rejects(linkPluginFolder(folder), { code: 'PLUGIN_ALREADY_INSTALLED' });

  createFolder('demo', { displayName: '새 이름' });
  assert.equal(scanPlugins()[0].displayName, '새 이름');
  assert.equal(readLinkedPlugin('demo')?.displayName, '새 이름');

  await uninstallPlugin('demo');
  assert.equal(scanPlugins().length, 0);
  assert.ok(fs.existsSync(path.join(folder, 'index.js')));
});

test('빌드하지 않은 폴더는 빠진 파일을 알리고 연결하지 않는다', async () => {
  const folder = createFolder('unbuilt', { entry: 'dist/index.js' });
  await assert.rejects(linkPluginFolder(folder), { code: 'PLUGIN_FILE_MISSING' });
  await assert.rejects(linkPluginFolder(path.join(home, 'none')), { code: 'PLUGIN_FOLDER_NOT_FOUND' });
  assert.equal(scanPlugins().length, 0);
});

test('원본을 옮겨 끊어진 링크는 목록에서 빠지고, 새 위치로 다시 연결할 수 있다', async () => {
  const folder = createFolder('moved');
  await linkPluginFolder(folder);
  const next = path.join(home, 'elsewhere');
  fs.renameSync(folder, next);
  assert.equal(scanPlugins().length, 0);
  await linkPluginFolder(next);
  assert.equal(scanPlugins()[0].linkedPath, next);
  await uninstallPlugin('moved');
});

test('등록된 프로젝트와 바로 아래 폴더에서 아직 연결하지 않은 플러그인만 찾는다', async () => {
  const root = createFolder('root-plugin');
  const nested = createFolder('root-plugin/nested', { name: 'nested', displayName: '안쪽' });
  // 웹 앱 manifest는 이름이 같아도 플러그인이 아니다.
  fs.mkdirSync(path.join(root, 'pwa'));
  fs.writeFileSync(path.join(root, 'pwa', 'manifest.json'), JSON.stringify({ name: 'pwa', short_name: 'pwa' }));

  const paths = () => findLinkablePlugins([root, path.join(home, 'none'), root]).map((plugin) => plugin.path);
  assert.deepEqual(paths(), [root, nested]);
  await linkPluginFolder(root);
  assert.deepEqual(paths(), [nested]);
  await uninstallPlugin('root-plugin');
});

test('git으로 설치한 폴더는 연결로 보지 않는다', () => {
  fs.cpSync(createFolder('copied'), path.join(getPluginsDir(), 'copied'), { recursive: true });
  assert.equal(scanPlugins()[0].linkedPath, null);
  assert.equal(readLinkedPlugin('copied'), null);
});

test('연결한 플러그인 서버는 원본 폴더 경로로 돈다', async () => {
  const folder = createFolder('served', { server: 'server.js' });
  fs.writeFileSync(path.join(folder, 'server.js'), `
    require('fs').writeFileSync('seen.txt', process.argv[1] + '\\n' + process.cwd());
    setInterval(() => {}, 1000);
    console.log(JSON.stringify({ ready: true, port: 4321 }));
  `);
  await linkPluginFolder(folder);
  await startPluginServer('served', path.join(getPluginsDir(), 'served'), 'server.js');
  assert.equal(getPluginPort('served'), 4321);
  await stopPluginServer('served');
  assert.equal(fs.readFileSync(path.join(folder, 'seen.txt'), 'utf-8'), `${path.join(folder, 'server.js')}\n${folder}`);
});
