/** A change to .mcpignore reaches a connected client without a reload. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { App, TFile } from 'obsidian';
import { SecureObsidianAPI } from '../../src/security';
import { MCPIgnoreManager } from '../../src/security/mcp-ignore-manager';
import { MCPServerPool } from '../../src/utils/mcp-server-pool';

/** `file` stands for .mcpignore: null when there is none, 'locked' when it cannot be read. */
async function connect(file: { state: { text: string; mtime: number } | null | 'locked' }) {
  const note = Object.assign(Object.create(TFile.prototype), {
    path: 'diary.md', name: 'diary.md', basename: 'diary', extension: 'md', stat: { size: 1, ctime: 0, mtime: 0 },
  }) as TFile;
  const current = () => {
    if (file.state === 'locked') throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return file.state;
  };
  const app = {
    vault: {
      configDir: '.obsidian', getName: () => 'Test',
      adapter: { basePath: '/test/vault', stat: async () => current(), read: async () => current()?.text },
      getAbstractFileByPath: (path: string) => (path === note.path ? note : null), getFileByPath: () => note,
      getFiles: () => [note], getMarkdownFiles: () => [note], read: async () => 'NOTE_TEXT', cachedRead: async () => 'NOTE_TEXT',
    },
    metadataCache: { getFileCache: () => ({}), resolvedLinks: {} },
    workspace: { getActiveFile: () => null },
  } as unknown as App;
  const ignoreManager = new MCPIgnoreManager(app);
  ignoreManager.setEnabled(true);
  const plugin = { settings: { readOnlyMode: false }, ignoreManager } as unknown as ConstructorParameters<typeof MCPServerPool>[2];
  const pool = new MCPServerPool(new SecureObsidianAPI(app, undefined, plugin as never), 2, plugin);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await pool.getOrCreateServer('s').connect(serverSide);
  const client = new Client({ name: 't', version: '1' });
  await client.connect(clientSide);
  return {
    canRead: async () => JSON.stringify(await client.callTool({ name: 'vault', arguments: { action: 'read', path: 'diary.md' } })).includes('NOTE_TEXT'),
    fileCount: async () => {
      const [entry] = (await client.readResource({ uri: 'obsidian://vault-info' })).contents;
      return (JSON.parse('text' in entry ? entry.text : '{}') as { files?: { total?: number } }).files?.total;
    },
    close: async () => { await client.close(); pool.shutdown(); },
  };
}

describe('a change to .mcpignore', () => {
  const file: Parameters<typeof connect>[0] = { state: null };
  let session: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => { file.state = { text: '# nothing', mtime: 1 }; session = await connect(file); });
  afterEach(() => session.close());

  it('hides a note from the next request, and shows it again', async () => {
    expect([await session.canRead(), await session.fileCount()]).toEqual([true, 1]);
    file.state = { text: 'diary.md', mtime: 2 };
    expect(await session.fileCount()).toBe(0);
    expect(await session.canRead()).toBe(false);
    file.state = { text: '', mtime: 3 };
    expect(await session.canRead()).toBe(true);
  });

  it('applies when the file is created and when it is deleted', async () => {
    file.state = null;
    expect(await session.canRead()).toBe(true);
    file.state = { text: 'diary.md', mtime: 2 };
    expect(await session.canRead()).toBe(false);
    file.state = null;
    expect(await session.canRead()).toBe(true);
  });

  it('keeps the last rules while the file cannot be read or is being replaced', async () => {
    file.state = { text: 'diary.md', mtime: 2 };
    expect(await session.canRead()).toBe(false);
    file.state = 'locked';
    expect(await session.canRead()).toBe(false);
    file.state = null;
    setTimeout(() => { file.state = { text: 'diary.md', mtime: 3 }; }, 50);
    expect(await session.canRead()).toBe(false);
  });
});
