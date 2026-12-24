/** A real server on loopback, asked the way a web page in the user's browser would ask. */
import { request } from 'node:http';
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

  const initialize = (origin?: string) => new Promise<{ status?: number; session?: unknown; text: string }>((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(origin && { Origin: origin }) };
    request(url, { method: 'POST', headers }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += String(chunk); });
      response.on('end', () => resolve({ status: response.statusCode, session: response.headers['mcp-session-id'], text }));
    }).on('error', reject).end(JSON.stringify(INITIALIZE));
  });

  it('gives a website no session, and says what to do', async () => {
    const { status, session, text } = await initialize('https://evil.example');
    expect({ status, session }).toEqual({ status: 403, session: undefined });
    expect(text).toContain('Turn authentication on');
  });

  it.each([undefined, 'http://localhost:6274'])('still serves a client with origin %s', async (origin) => {
    const { status, session } = await initialize(origin);
    expect(status).toBe(200);
    expect(session).toBeTruthy();
  });
});
