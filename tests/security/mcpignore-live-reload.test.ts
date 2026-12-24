/** A change to .mcpignore reaches a connected client without a reload. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { App, TFile } from 'obsidian';
import { SecureObsidianAPI } from '../../src/security';
import { MCPIgnoreManager } from '../../src/security/mcp-ignore-manager';
import { MCPServerPool } from '../../src/utils/mcp-server-pool';

type State = { text: string; mtime: number } | null;
/** Stands for .mcpignore on disk. `state` is null when there is no file. */
interface Disk { state: State; statFails?: boolean; readFails?: boolean; stuck?: boolean; written: string[]; checks: number }

async function connect(disk: Disk) {
  const note = Object.assign(Object.create(TFile.prototype), {
    path: 'diary.md', name: 'diary.md', basename: 'diary', extension: 'md', stat: { size: 1, ctime: 0, mtime: 0 },
  }) as TFile;
  const busy = () => Object.assign(new Error('busy'), { code: 'EBUSY' });
  const adapter = {
    basePath: '/test/vault',
    stat: async () => {
      disk.checks++;
      if (disk.stuck) await new Promise(() => undefined);
      if (disk.statFails) throw busy();
      return disk.state && { mtime: disk.state.mtime, size: disk.state.text.length };
    },
    read: async () => {
      if (disk.readFails) throw busy();
      return disk.state?.text ?? '';
    },
    write: async (_path: string, text: string) => { disk.written.push(text); disk.state = { text, mtime: (disk.state?.mtime ?? 0) + 1 }; },
  };
  const app = {
    vault: {
      configDir: '.obsidian', getName: () => 'Test',
      adapter,
      getAbstractFileByPath: (path: string) => (path === note.path ? note : null), getFileByPath: () => note,
      getFiles: () => [note], getMarkdownFiles: () => [note], read: async () => 'NOTE_TEXT', cachedRead: async () => 'NOTE_TEXT',
    },
    metadataCache: { getFileCache: () => ({}), resolvedLinks: {} },
    workspace: { getActiveFile: () => null },
  } as unknown as App;
  const ignoreManager = new MCPIgnoreManager(app);
  ignoreManager.setEnabled(true);
  const plugin = { settings: { readOnlyMode: false }, ignoreManager } as unknown as ConstructorParameters<typeof MCPServerPool>[2];
  const pool = new MCPServerPool(new SecureObsidianAPI(app, undefined, plugin), 2, plugin);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await pool.getOrCreateServer('s').connect(serverSide);
  const client = new Client({ name: 't', version: '1' });
  await client.connect(clientSide);
  const read = async () => JSON.stringify(await client.callTool({ name: 'vault', arguments: { action: 'read', path: 'diary.md' } }));
  return {
    ignoreManager,
    read,
    canRead: async () => (await read()).includes('NOTE_TEXT'),
    fileCount: async () => {
      const [entry] = (await client.readResource({ uri: 'obsidian://vault-info' })).contents;
      return (JSON.parse('text' in entry ? entry.text : '{}') as { files?: { total?: number } }).files?.total;
    },
    close: async () => { await client.close(); pool.shutdown(); },
  };
}

describe('a change to .mcpignore', () => {
  const HIDE = 'diary.md';
  let disk: Disk;
  let session: Awaited<ReturnType<typeof connect>>;
  const start = async (state: State, more: Partial<Disk> = {}) => {
    disk = { state, written: [], checks: 0, ...more };
    session = await connect(disk);
  };
  afterEach(async () => { jest.restoreAllMocks(); session.ignoreManager.setEnabled(false); await session.close(); });

  it('hides a note from the next request, and shows it again', async () => {
    await start({ text: '# nothing', mtime: 1 });
    expect([await session.canRead(), await session.fileCount()]).toEqual([true, 1]);
    disk.state = { text: HIDE, mtime: 2 };
    expect(await session.fileCount()).toBe(0);
    expect(await session.canRead()).toBe(false);
    disk.state = { text: '', mtime: 3 };
    expect(await session.canRead()).toBe(true);
  });

  it('is noticed when the date stays the same but the size does not, also with date 0', async () => {
    await start({ text: '# nothing', mtime: 0 });
    expect(await session.canRead()).toBe(true);
    disk.state = { text: HIDE, mtime: 0 };
    expect(await session.canRead()).toBe(false);
  });

  it.each(['statFails', 'readFails'] as const)('waits while the file cannot be read (%s), and is then applied', async (failure) => {
    await start({ text: HIDE, mtime: 1 });
    expect(await session.canRead()).toBe(false);
    disk.state = { text: '# nothing', mtime: 2 };
    disk[failure] = true;
    expect(await session.canRead()).toBe(false);
    await expect(session.ignoreManager.forceReload()).rejects.toThrow('busy');
    expect(await session.canRead()).toBe(false);
    disk[failure] = false;
    expect(await session.canRead()).toBe(true);
  });

  it.each(['statFails', 'readFails'] as const)('refuses requests while the file has never been read (%s)', async (failure) => {
    await start({ text: HIDE, mtime: 1 }, { [failure]: true });
    expect(await session.read()).toContain('.mcpignore cannot be read');
    await expect(session.fileCount()).rejects.toThrow('.mcpignore cannot be read');
    disk[failure] = false;
    expect(await session.canRead()).toBe(false);
    expect(await session.fileCount()).toBe(0);
  });

  it.each(['statFails', 'readFails'] as const)('refuses requests when a file appears that cannot be read (%s)', async (failure) => {
    await start(null);
    expect(await session.canRead()).toBe(true);
    disk.state = { text: HIDE, mtime: 1 };
    disk[failure] = true;
    expect(await session.read()).toContain('.mcpignore cannot be read');
    disk[failure] = false;
    expect(await session.canRead()).toBe(false);
  });

  it.each([0, -1000, 2000])('is applied only when the save is complete, with a clock that is %d ms off', async (off) => {
    await start({ text: HIDE, mtime: 1 });
    expect(await session.canRead()).toBe(false);
    disk.state = { text: '', mtime: Date.now() + off };
    setTimeout(() => { disk.state = { text: `# more\n${HIDE}`, mtime: Date.now() + off }; }, 60);
    expect(await session.canRead()).toBe(false);
  });

  it.each(['statFails', 'readFails'] as const)('refuses requests while a file it has never read is missing for a moment (%s)', async (failure) => {
    await start({ text: HIDE, mtime: 1 }, { [failure]: true });
    expect(await session.read()).toContain('.mcpignore cannot be read');
    const saved = disk.state;
    disk[failure] = false;
    disk.state = null;
    expect(await session.read()).toContain('.mcpignore cannot be read');
    await expect(session.ignoreManager.addPattern('work/')).rejects.toThrow('missing');
    disk.state = saved;
    expect(await session.canRead()).toBe(false);
  });

  it.each([false, true])('does not take two short gaps for one long one (file locked in between: %s)', async (locked) => {
    const timers: (() => void)[] = [];
    const realTimeout = window.setTimeout.bind(window);
    jest.spyOn(window, 'setTimeout').mockImplementation(((run: () => void, ms: number) =>
      (ms === 10_000 ? timers.push(run) : realTimeout(run, ms))) as unknown as typeof window.setTimeout);
    await start({ text: HIDE, mtime: 1 });
    await session.canRead();
    const saved = disk.state;
    disk.state = null;
    expect(await session.canRead()).toBe(false);
    disk.state = saved;
    disk.statFails = locked;
    expect(timers).toHaveLength(1);
    timers[0](); // Ten seconds later, without any request in between.
    await new Promise((resolve) => { realTimeout(resolve, 20); });
    disk.statFails = false;
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 3_600_000);
    disk.state = null;
    expect(await session.canRead()).toBe(false);
  });

  it('drops the rules of a deleted file after a while, or at once on request', async () => {
    await start({ text: HIDE, mtime: 1 });
    expect(await session.canRead()).toBe(false);
    disk.state = null;
    expect(await session.canRead()).toBe(false);
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 11_000);
    expect(await session.canRead()).toBe(true);
    clock.mockRestore();
    disk.state = { text: HIDE, mtime: 5 };
    expect(await session.canRead()).toBe(false);
    disk.state = null;
    await session.ignoreManager.forceReload();
    expect(await session.canRead()).toBe(true);
  });

  it('answers with the last rules when the drive does not respond', async () => {
    await start({ text: HIDE, mtime: 1 });
    expect(await session.canRead()).toBe(false);
    disk.stuck = true;
    const begin = Date.now();
    expect(await Promise.all([session.canRead(), session.canRead(), session.canRead()])).toEqual([false, false, false]);
    expect(Date.now() - begin).toBeLessThan(4500);
  });

  it('is found by a request that arrives while an earlier check runs, and checks are shared', async () => {
    await start({ text: '# nothing', mtime: 1 });
    await session.canRead();
    disk.checks = 0;
    const early = session.ignoreManager.loadIgnoreFile();
    disk.state = { text: HIDE, mtime: 2 };
    await Promise.all([early, ...Array.from({ length: 20 }, () => session.ignoreManager.loadIgnoreFile())]);
    expect(session.ignoreManager.isExcluded('diary.md')).toBe(true);
    expect(disk.checks).toBeLessThanOrEqual(4);
  });

  it('from the context menu creates the file when there is none', async () => {
    await start(null);
    await session.canRead();
    await session.ignoreManager.addPattern(HIDE);
    expect(disk.state?.text).toContain(`\n${HIDE}\n`);
    expect(await session.canRead()).toBe(false);
  });

  it('from the context menu keeps the rules that are there', async () => {
    await start({ text: `${HIDE}\n`, mtime: 1 });
    await session.canRead();
    for (const failure of ['statFails', 'readFails'] as const) {
      disk[failure] = true;
      await expect(session.ignoreManager.addPattern('work/')).rejects.toThrow('busy');
      disk[failure] = false;
    }
    // Another program has just deleted the file, or has saved half of it.
    const saved = disk.state;
    disk.state = null;
    await expect(session.ignoreManager.addPattern('work/')).rejects.toThrow('missing');
    expect(disk.written).toEqual([]);
    disk.state = { text: '', mtime: 1 };
    setTimeout(() => { disk.state = saved; }, 60);
    await session.ignoreManager.addPattern('work/');
    expect(disk.written).toEqual([`${HIDE}\nwork/\n`]);
    expect(await session.canRead()).toBe(false);
  });
});
