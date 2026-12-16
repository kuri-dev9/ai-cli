import { AppError } from '@/shared/utils.js';

type PluginManifest = Record<string, unknown> & {
  name: string;
  dirName?: string;
  enabled?: boolean;
  server?: unknown;
};

type PluginConfig = Record<string, { enabled?: boolean; secrets?: Record<string, unknown> }>;

type PluginDependencies = {
  scanPlugins(): PluginManifest[];
  readConfig(): PluginConfig;
  saveConfig(config: PluginConfig): void;
  getPluginDirectory(pluginName: string): string | null;
  getPluginsDirectory(): string;
  resolveAsset(pluginName: string, assetPath: string): string | null;
  assetIsFile(assetPath: string): boolean;
  contentType(assetPath: string): string;
  install(url: string): Promise<unknown>;
  /** git 주소가 아닌 이 컴퓨터의 폴더 경로인지 본다. */
  isLocalPath(input: string): boolean;
  linkFolder(folder: string): Promise<unknown>;
  /** 등록된 프로젝트에서 찾은, 아직 연결하지 않은 플러그인 폴더. */
  findLinkable(): unknown[];
  /** 연결한 폴더의 manifest. 설치한 플러그인이면 null이다. */
  readLinked(pluginName: string): unknown;
  update(pluginName: string): Promise<unknown>;
  uninstall(pluginName: string): Promise<unknown>;
  startServer(pluginName: string, pluginDirectory: string, serverConfig: unknown): Promise<number>;
  stopServer(pluginName: string): Promise<void>;
  getServerPort(pluginName: string): number | undefined;
  isServerRunning(pluginName: string): boolean;
  joinPath(...parts: string[]): string;
  logError(message: string, error: unknown): void;
};

function validatePluginName(pluginName: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(pluginName)) {
    throw new AppError('Invalid plugin name', { code: 'INVALID_PLUGIN_NAME', statusCode: 400 });
  }
}

function normalizePluginManifest(value: unknown): PluginManifest {
  if (typeof value !== 'object' || value === null) {
    throw new AppError('Plugin manifest is invalid', {
      code: 'INVALID_PLUGIN_MANIFEST',
      statusCode: 400,
    });
  }
  const manifest = value as Record<string, unknown>;
  if (typeof manifest.name !== 'string') {
    throw new AppError('Plugin manifest is missing its name', {
      code: 'INVALID_PLUGIN_MANIFEST',
      statusCode: 400,
    });
  }
  return manifest as PluginManifest;
}

/** Creates plugin-management workflows around loader and process adapters. */
export function createPluginsService(dependencies: PluginDependencies) {
  async function startServerIfAvailable(plugin: PluginManifest): Promise<void> {
    if (!plugin.server || dependencies.isServerRunning(plugin.name)) return;
    const pluginDirectory = dependencies.getPluginDirectory(plugin.name);
    if (!pluginDirectory) return;
    try {
      await dependencies.startServer(plugin.name, pluginDirectory, plugin.server);
    } catch (error) {
      dependencies.logError(`Failed to start plugin server for ${plugin.name}`, error);
    }
  }

  async function reloadLinked(pluginName: string, plugin: PluginManifest) {
    if (dependencies.isServerRunning(pluginName)) await dependencies.stopServer(pluginName);
    const enabled = dependencies.readConfig()[plugin.name]?.enabled !== false;
    const pluginDirectory = dependencies.getPluginDirectory(plugin.name);
    if (plugin.server && enabled && pluginDirectory) {
      try {
        await dependencies.startServer(plugin.name, pluginDirectory, plugin.server);
      } catch (error) {
        // 고치는 중에 쓰는 기능이라 켜지지 않은 까닭을 화면까지 보낸다.
        throw new AppError(error instanceof Error ? error.message : String(error), {
          code: 'PLUGIN_SERVER_START_FAILED', statusCode: 502,
        });
      }
    }
    return { success: true, plugin };
  }

  return {
    list() {
      return {
        plugins: dependencies.scanPlugins().map((plugin) => ({
          ...plugin,
          serverRunning: plugin.server ? dependencies.isServerRunning(plugin.name) : false,
        })),
      };
    },
    listLinkable() {
      return { plugins: dependencies.findLinkable() };
    },
    getManifest(pluginName: string) {
      validatePluginName(pluginName);
      const plugin = dependencies.scanPlugins().find((candidate) => candidate.name === pluginName);
      if (!plugin) throw new AppError('Plugin not found', { code: 'PLUGIN_NOT_FOUND', statusCode: 404 });
      return plugin;
    },
    resolveAsset(pluginName: string, assetPath: string) {
      validatePluginName(pluginName);
      if (!assetPath) throw new AppError('No asset path specified', { code: 'PLUGIN_ASSET_REQUIRED', statusCode: 400 });
      const resolvedPath = dependencies.resolveAsset(pluginName, assetPath);
      if (!resolvedPath || !dependencies.assetIsFile(resolvedPath)) {
        throw new AppError('Asset not found', { code: 'PLUGIN_ASSET_NOT_FOUND', statusCode: 404 });
      }
      return { path: resolvedPath, contentType: dependencies.contentType(resolvedPath) };
    },
    async setEnabled(pluginName: string, enabled: unknown) {
      validatePluginName(pluginName);
      if (typeof enabled !== 'boolean') {
        throw new AppError('"enabled" must be a boolean', { code: 'INVALID_PLUGIN_ENABLED', statusCode: 400 });
      }
      const plugin = this.getManifest(pluginName);
      const config = dependencies.readConfig();
      config[pluginName] = { ...config[pluginName], enabled };
      dependencies.saveConfig(config);
      if (plugin.server && enabled) await startServerIfAvailable(plugin);
      if (plugin.server && !enabled && dependencies.isServerRunning(pluginName)) {
        await dependencies.stopServer(pluginName);
      }
      return { success: true, name: pluginName, enabled };
    },
    async install(urlInput: unknown) {
      const url = typeof urlInput === 'string' ? urlInput.trim() : '';
      if (url && dependencies.isLocalPath(url)) {
        const linked = normalizePluginManifest(await dependencies.linkFolder(url));
        await startServerIfAvailable(linked);
        return { success: true, plugin: linked };
      }
      if (!url || (!url.startsWith('https://') && !url.startsWith('git@'))) {
        throw new AppError('URL must start with https:// or git@', { code: 'INVALID_PLUGIN_URL', statusCode: 400 });
      }
      const plugin = normalizePluginManifest(await dependencies.install(url));
      await startServerIfAvailable(plugin);
      return { success: true, plugin };
    },
    async update(pluginName: string) {
      validatePluginName(pluginName);
      // 연결한 폴더는 받을 것이 없다. manifest가 멀쩡할 때만 서버를 내렸다 새 코드로 켠다.
      const linked = dependencies.readLinked(pluginName);
      if (linked) return reloadLinked(pluginName, normalizePluginManifest(linked));
      const wasRunning = dependencies.isServerRunning(pluginName);
      if (wasRunning) await dependencies.stopServer(pluginName);
      const plugin = normalizePluginManifest(await dependencies.update(pluginName));
      if (wasRunning) await startServerIfAvailable(plugin);
      return { success: true, plugin };
    },
    async prepareRpc(pluginName: string) {
      validatePluginName(pluginName);
      let port = dependencies.getServerPort(pluginName);
      if (!port) {
        const plugin = this.getManifest(pluginName);
        if (!plugin.server) throw new AppError('Plugin server is not running', { code: 'PLUGIN_SERVER_UNAVAILABLE', statusCode: 503 });
        if (!plugin.enabled) throw new AppError('Plugin is disabled', { code: 'PLUGIN_DISABLED', statusCode: 503 });
        const pluginDirectory = dependencies.joinPath(
          dependencies.getPluginsDirectory(),
          plugin.dirName ?? plugin.name,
        );
        port = await dependencies.startServer(pluginName, pluginDirectory, plugin.server);
      }
      const secrets = dependencies.readConfig()[pluginName]?.secrets ?? {};
      return { port, secrets };
    },
    async uninstall(pluginName: string) {
      validatePluginName(pluginName);
      if (dependencies.isServerRunning(pluginName)) await dependencies.stopServer(pluginName);
      await dependencies.uninstall(pluginName);
      return { success: true, name: pluginName };
    },
  };
}
