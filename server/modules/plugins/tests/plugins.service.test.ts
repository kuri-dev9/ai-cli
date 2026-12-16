import assert from 'node:assert/strict';
import test from 'node:test';

import { createPluginsService } from '../plugins.service.js';

type Dependencies = Parameters<typeof createPluginsService>[0];

function dependencies(overrides: Partial<Dependencies> = {}): Dependencies {
  return {
    scanPlugins: () => [], readConfig: () => ({}), saveConfig: () => undefined,
    getPluginDirectory: () => null, getPluginsDirectory: () => '/plugins',
    resolveAsset: () => null, assetIsFile: () => false, contentType: () => 'text/plain',
    install: async () => ({ name: 'plugin', dirName: 'plugin' }),
    isLocalPath: () => false, linkFolder: async () => null, findLinkable: () => [], readLinked: () => null,
    update: async () => ({ name: 'plugin', dirName: 'plugin' }),
    uninstall: async () => undefined, startServer: async () => 4000,
    stopServer: async () => undefined, getServerPort: () => undefined,
    isServerRunning: () => false, joinPath: (...parts) => parts.join('/'),
    logError: () => undefined, ...overrides,
  };
}

test('setEnabled persists configuration and starts an enabled plugin server', async () => {
  const operations: string[] = [];
  const service = createPluginsService(dependencies({
    scanPlugins: () => [{ name: 'demo', dirName: 'demo', server: { entry: 'server.js' } }],
    getPluginDirectory: () => '/plugins/demo',
    saveConfig: () => operations.push('save'),
    startServer: async () => { operations.push('start'); return 4000; },
  }));
  await service.setEnabled('demo', true);
  assert.deepEqual(operations, ['save', 'start']);
});

test('연결한 플러그인은 git을 거치지 않고, 꺼져 있던 서버도 새 코드로 켠다', async () => {
  const operations: string[] = [];
  const service = createPluginsService(dependencies({
    readLinked: () => ({ name: 'demo', server: 'server.js' }),
    getPluginDirectory: () => '/plugins/demo',
    update: async () => { operations.push('git'); return {}; },
    startServer: async () => { operations.push('start'); return 4000; },
  }));
  await service.update('demo');
  assert.deepEqual(operations, ['start']);
});

test('연결한 플러그인의 서버가 켜지지 않으면 까닭을 알린다', async () => {
  const service = createPluginsService(dependencies({
    readLinked: () => ({ name: 'demo', server: 'server.js' }),
    getPluginDirectory: () => '/plugins/demo',
    startServer: async () => { throw new Error('exited with code 1'); },
  }));
  await assert.rejects(service.update('demo'), { code: 'PLUGIN_SERVER_START_FAILED', message: 'exited with code 1' });
});
