import { MCPHttpServer } from '../src/mcp-server';
import { App } from 'obsidian';

// Mock the fs module to prevent file system operations in tests
jest.mock('fs', () => ({
  existsSync: jest.fn(() => false),
  mkdirSync: jest.fn(),
  readFileSync: jest.fn(),
  writeFileSync: jest.fn()
}));

describe('MCPHttpServer', () => {
  let mockApp: App;
  const servers: MCPHttpServer[] = [];

  beforeEach(() => {
    mockApp = new App();
    // Mock the vault adapter for the SecurePathValidator
    mockApp.vault = {
      ...mockApp.vault,
      adapter: {
        basePath: '/mock/vault/path'
      }
    } as any;
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => server.stop()));
  });

  test('should create server instance', () => {
    const server = new MCPHttpServer(mockApp, 3001);
    servers.push(server);
    expect(server).toBeInstanceOf(MCPHttpServer);
    expect(server.getPort()).toBe(3001);
    expect(server.isServerRunning()).toBe(false);
  });

  test('should get correct port', () => {
    const server = new MCPHttpServer(mockApp, 4001);
    servers.push(server);
    expect(server.getPort()).toBe(4001);
  });

  // Note: Actual server start/stop tests would require more complex mocking
  // of Express and network interfaces. For now, we test the basic instantiation.
});

describe('MCPHttpServer shutdown before start', () => {
  test('stop releases background resources even when the server was never started', async () => {
    const mockApp = new App();
    mockApp.vault = {
      ...mockApp.vault,
      adapter: { basePath: '/mock/vault/path' }
    } as any;
    const server = new MCPHttpServer(mockApp, 3001);
    const stopSessionManager = jest.spyOn((server as any).sessionManager, 'stop');
    const shutdownPool = jest.spyOn((server as any).connectionPool, 'shutdown');

    await server.stop();

    expect(stopSessionManager).toHaveBeenCalledTimes(1);
    expect(shutdownPool).toHaveBeenCalledTimes(1);
  });
});
