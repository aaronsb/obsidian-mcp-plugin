import * as fs from 'node:fs';
import * as path from 'node:path';
import { App } from 'obsidian';
import { MCPHttpServer } from '../src/mcp-server';
import { clientUrl, getClientSetups, serverName } from '../src/utils/client-setup';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const ADDRESS = 'http://localhost:3001/mcp';
const documented = getClientSetups({ url: ADDRESS, apiKey: 'YOUR_API_KEY' });
const withSnippets = documented.filter((setup) => setup.snippet !== undefined);

/** The section of docs/clients.md headed by the client's name. */
function section(name: string): string {
  const [, rest] = read('docs/clients.md').split(`\n### ${name}\n`);
  return rest?.split(/\n##+ /)[0] ?? '';
}

describe('client setups', () => {
  it.each(documented)('$name has its own section in the client guide', ({ name }) => {
    expect(section(name)).not.toBe('');
  });

  it.each(withSnippets)('the guide shows the same $name setup as the settings page', ({ name, snippet }) => {
    expect(section(name)).toContain(`\n${snippet}\n\`\`\``);
  });

  it.each(documented.filter(({ file }) => file !== undefined))('the guide names the same file for $name', ({ name, file, instructions }) => {
    expect(section(name)).toContain(`\`${file}\``);
    expect(instructions).toContain(file);
  });

  it('gives a file for every setup that is not a command or a bundle', () => {
    expect(documented.filter(({ file }) => file === undefined).map(({ id }) => id)).toEqual(['claude-desktop', 'claude-code']);
  });

  it('the README shows the same Claude Code command', () => {
    expect(read('README.md')).toContain(documented.find(({ id }) => id === 'claude-code')?.snippet);
  });

  it.each(withSnippets)('$name gets the address and the key', ({ snippet }) => {
    expect(snippet).toContain(ADDRESS);
    expect(snippet).toContain('Bearer YOUR_API_KEY');
  });

  it.each(getClientSetups({ url: ADDRESS }).filter(({ snippet }) => snippet !== undefined))(
    '$name sends no Authorization header when authentication is off',
    ({ snippet }) => {
      expect(snippet).toContain(ADDRESS);
      expect(snippet).not.toMatch(/authorization|bearer|headers?\b/i);
    },
  );

  it('never wraps the address in a transport block, which clients reject (#124)', () => {
    const shown = [read('README.md'), read('docs/clients.md'), ...withSnippets.map(({ snippet }) => snippet)];
    for (const text of shown) expect(text).not.toMatch(/"transport"\s*:\s*\{/);
  });
});

describe('serverName', () => {
  it.each([
    ['Work', 'obsidian-work'],
    ["Zoë's Notes (2026)", 'obsidian-zoe-s-notes-2026'],
    ['Obsidian', 'obsidian'],
    ['日本語', 'obsidian'],
    ['', 'obsidian'],
    ['"; rm -rf ~ #', 'obsidian-rm-rf'],
  ])('turns the vault name %j into %s', (vault, expected) => {
    expect(serverName(vault)).toBe(expected);
  });

  it('stays short, because clients put it in front of every tool name', () => {
    expect(serverName('a very long vault name that goes on and on')).toMatch(/^obsidian-[a-z0-9-]{1,24}$/);
  });

  it('gives two vaults separate entries in every client', () => {
    const [work, home] = ['Work', 'Home'].map((vaultName) => getClientSetups({ url: ADDRESS, vaultName }));
    work.forEach(({ snippet }, i) => {
      if (snippet) expect(snippet.replace(/obsidian-work/g, 'obsidian-home')).toBe(home[i].snippet);
      if (snippet) expect(snippet).toContain('obsidian-work');
    });
  });
});

describe('clientUrl', () => {
  it.each([
    [{ https: false, port: 3002, listenHost: '127.0.0.1' }, 'http://localhost:3002/mcp'],
    [{ https: true, port: 3443, listenHost: '0.0.0.0' }, 'https://localhost:3443/mcp'],
    [{ https: false, port: 3001, listenHost: '172.17.0.1' }, 'http://172.17.0.1:3001/mcp'],
    [{ https: false, port: 3001, listenHost: 'fd00::1' }, 'http://[fd00::1]:3001/mcp'],
  ])('%j is reached at %s', (server, expected) => {
    expect(clientUrl(server)).toBe(expected);
  });

  it('comes from the port the server is using, not the one in the settings', async () => {
    const app = new App();
    app.vault = { ...app.vault, adapter: { basePath: '/mock' } } as unknown as App['vault'];
    const settings = { httpPort: 3001, httpsEnabled: false };
    const server = new MCPHttpServer(app, 39417, { settings } as unknown as ConstructorParameters<typeof MCPHttpServer>[2]);
    try {
      await server.start();
      expect(server.getClientUrl()).toBe('http://localhost:39417/mcp');
    } finally {
      await server.stop();
    }
  });
});

describe('links between the docs', () => {
  const slug = (heading: string) => heading.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-');
  const anchors = (file: string) => [...read(file).matchAll(/^#+ (.+)$/gm)].map(([, heading]) => slug(heading));
  const links = ['README.md', 'docs/clients.md', 'docs/troubleshooting.md'].flatMap((from) =>
    [...read(from).matchAll(/\]\(([\w./-]*\.md)?#([\w-]+)\)/g)].map(([, target, anchor]) => ({
      from,
      to: target ? path.posix.join(path.posix.dirname(from), target) : from,
      anchor,
    })));

  it.each(links)('$from links to #$anchor in $to', ({ to, anchor }) => {
    expect(anchors(to)).toContain(anchor);
  });

  it('the settings page links to a section that exists', () => {
    const [, anchor] = /clients\.md#([\w-]+)/.exec(read('src/main.ts')) ?? [];
    expect(anchors('docs/clients.md')).toContain(anchor);
  });
});
