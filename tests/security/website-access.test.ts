/** A real server on loopback, asked the way a web page in the user's browser would ask. */
import { createServer, type AddressInfo } from 'node:net';
import { App } from 'obsidian';
import { MCPHttpServer } from '../../src/mcp-server';

const INITIALIZE = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'page', version: '1' } },
};

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

describe('a server without authentication', () => {
  let server: MCPHttpServer;
  let url: string;

  beforeEach(async () => {
    const app = new App();
    app.vault = { ...app.vault, configDir: '.obsidian', getName: () => 'Test', adapter: { basePath: '/mock' } } as unknown as App['vault'];
    const port = await freePort();
    const settings = { httpPort: port, httpsEnabled: false, apiKey: 'key', dangerouslyDisableAuth: true };
    server = new MCPHttpServer(app, port, { settings } as unknown as ConstructorParameters<typeof MCPHttpServer>[2]);
    await server.start();
    url = `http://127.0.0.1:${port}/mcp`;
  });
  afterEach(() => server.stop());

  const initialize = (origin?: string) => fetch(url, {
    method: 'POST', body: JSON.stringify(INITIALIZE),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(origin && { Origin: origin }) },
  });

  it('gives a website no session, and says what to do', async () => {
    const response = await initialize('https://evil.example');
    expect(response.status).toBe(403);
    expect(response.headers.get('mcp-session-id')).toBeNull();
    expect(await response.text()).toContain('Turn authentication on');
  });

  it.each([undefined, 'http://localhost:6274'])('still serves a client with origin %s', async (origin) => {
    const response = await initialize(origin);
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeTruthy();
    await response.body?.cancel();
  });
});
