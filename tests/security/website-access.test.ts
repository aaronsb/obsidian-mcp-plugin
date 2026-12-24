/** A real server on loopback, asked the way a web page in the user's browser would ask. */
import { request, type IncomingHttpHeaders } from 'node:http';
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
    app.vault = { ...app.vault, configDir: '.obsidian', getName: () => 'VAULT_NAME', adapter: { basePath: '/mock' } } as unknown as App['vault'];
    const port = await freePort();
    const settings = { httpPort: port, httpsEnabled: false, apiKey: 'key', dangerouslyDisableAuth: true };
    server = new MCPHttpServer(app, port, { settings } as unknown as ConstructorParameters<typeof MCPHttpServer>[2]);
    await server.start();
    url = `http://127.0.0.1:${port}`;
  });
  afterEach(() => server.stop());

  type Reply = { status?: number; headers: IncomingHttpHeaders; text: string };
  const ask = (method: string, path: string, more: { origin?: string; body?: string; headers?: object } = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const headers = {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        ...(more.origin && { Origin: more.origin }), ...more.headers,
      };
      request(url + path, { method, headers }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += String(chunk); });
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
      }).on('error', reject).end(more.body);
    });
  const EVIL = 'https://evil.example';
  const initialize = (origin?: string) => ask('POST', '/mcp', { origin, body: JSON.stringify(INITIALIZE) });

  it('gives a website no session, and says what to do', async () => {
    const { status, headers, text } = await initialize(EVIL);
    expect({ status, session: headers['mcp-session-id'] }).toEqual({ status: 403, session: undefined });
    expect(text).toContain('Turn authentication on');
  });

  it.each([
    ['GET', '/'], ['GET', '/mcp-info'], ['GET', '/.well-known/appspecific/com.mcp.obsidian-mcp'], ['GET', '/mcp'], ['DELETE', '/mcp'],
    ['POST', '/mcp', '{bad'],
  ])('refuses a website for %s %s', async (method, path, body = undefined) => {
    const { status, text } = await ask(method, path, { origin: EVIL, body });
    expect(status).toBe(403);
    expect(text).not.toMatch(/SyntaxError|node_modules/);
  });

  it('names nothing from the vault to a GET without an origin', async () => {
    for (const path of ['/', '/mcp-info', '/.well-known/appspecific/com.mcp.obsidian-mcp', '/mcp']) {
      expect((await ask('GET', path)).text).not.toContain('VAULT_NAME');
    }
  });

  it('lets a page on this computer send the headers of the protocol', async () => {
    const { headers } = await ask('OPTIONS', '/mcp', {
      origin: 'http://localhost:6274', headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'mcp-protocol-version' },
    });
    expect(headers['access-control-allow-headers']?.toLowerCase()).toContain('mcp-protocol-version');
  });

  it.each([undefined, 'http://localhost:6274'])('still serves a client with origin %s', async (origin) => {
    const { status, headers } = await initialize(origin);
    expect(status).toBe(200);
    expect(headers['mcp-session-id']).toBeTruthy();
  });
});
