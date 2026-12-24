import { createServer, type AddressInfo } from 'node:net';
import { App, Setting } from 'obsidian';
import ObsidianMCPPlugin, { MCPSettingTab } from '../src/main';
import { MCPHttpServer } from '../src/mcp-server';
import { DEFAULT_SETTINGS } from '../src/plugin-settings';

const HTTPS = { httpsEnabled: true, certificateConfig: { enabled: true } };

function createPlugin(settings: object): ObsidianMCPPlugin {
  const app = new App();
  app.vault.adapter = { basePath: '/mock/vault/path' } as never;
  const plugin = new ObsidianMCPPlugin(app, {} as never);
  plugin.settings = { ...DEFAULT_SETTINGS, ...settings };
  jest.spyOn(plugin, 'updateStatusBar').mockImplementation();
  return plugin;
}

/** The text field and the Apply button of a port row on the settings page. */
function renderPortRow(plugin: ObsidianMCPPlugin, group: string, name: string): any[] {
  const tab = new MCPSettingTab(plugin.app, plugin) as any;
  tab.update = jest.fn();
  const row = tab[group]().items.find((item: { name: string }) => item.name === name);
  const setting = new Setting({} as never);
  row.render(setting);
  return setting.components;
}

/** Runs the callback while another program holds a port. */
async function withTakenPort(callback: (port: number) => Promise<void>): Promise<void> {
  const other = createServer();
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  try {
    await callback((other.address() as AddressInfo).port);
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
}

describe('server ports', () => {
  let plugin: ObsidianMCPPlugin;

  beforeEach(() => {
    // The ports are what matters here, so nothing listens and no certificate is made.
    jest.spyOn(MCPHttpServer.prototype, 'start').mockImplementation(async function (this: MCPHttpServer) {
      (this as unknown as { isRunning: boolean }).isRunning = true;
    });
  });

  afterEach(async () => {
    await plugin.stopMCPServer();
    jest.restoreAllMocks();
  });

  it.each([
    ['HTTP', 'httpPort', {}],
    ['HTTPS', 'httpsPort', HTTPS],
  ])('starts on another port when the %s port is taken', async (_protocol, key, settings) => {
    await withTakenPort(async (port) => {
      plugin = createPlugin({ ...settings, [key]: port });

      await plugin.startMCPServer();

      expect(plugin.mcpServer?.getPort()).toBeGreaterThan(port);
    });
  });

  it('knows its own HTTPS port', async () => {
    plugin = createPlugin({ ...HTTPS, autoDetectPortConflicts: false });
    await plugin.startMCPServer();

    expect(await plugin.checkPortConflict(DEFAULT_SETTINGS.httpsPort)).toBe('this-server');
  });

  it.each([
    ['HTTP', 'httpPort', 'serverGroup', 'Server port', {}],
    ['HTTPS', 'httpsPort', 'httpsGroup', 'Secure port', HTTPS],
  ])('restarts on a new %s port once it is applied', async (_protocol, key, group, name, settings) => {
    jest.useFakeTimers();
    plugin = createPlugin({ ...settings, autoDetectPortConflicts: false });
    await plugin.startMCPServer();
    const oldPort = plugin.mcpServer?.getPort();

    const [text, apply] = renderPortRow(plugin, group, name);
    text.type('4567');
    expect(plugin.mcpServer?.getPort()).toBe(oldPort);

    await apply.click();
    jest.useRealTimers();

    expect(plugin.settings).toHaveProperty(key, 4567);
    expect(plugin.mcpServer?.getPort()).toBe(4567);
  });
});
