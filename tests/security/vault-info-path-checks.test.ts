/**
 * `obsidian://vault-info` MCP resource path checks (#362).
 *
 * The `obsidian://vault-info` resource used to read `app.workspace.getActiveFile()`
 * and `app.vault.getAllLoadedFiles()` / `getMarkdownFiles()` directly, outside
 * `SecureObsidianAPI`. When an `.mcpignore`-excluded note or a config-directory
 * file was open in Obsidian, any MCP client reading the resource learned its
 * name and path, and total file counts included `.mcpignore`d files.
 *
 * Active-file metadata now goes through `SecureObsidianAPI.getActiveFileMetadata()`
 * (applying the same READ validation as `view.active`: `PATH_BLOCKED`,
 * `CONFIG_DIR_PROTECTED`, `ACTIVE_FILE_CHANGED`) and omits `activeFile` (`null`)
 * when validation refuses. File counts go through
 * `SecureObsidianAPI.getVaultFileCounts()`, excluding `.mcpignore`d, blocked,
 * and config-directory paths so counts match what the client is allowed to see.
 *
 * Real `MCPServerPool`, real `SecureObsidianAPI`, real `VaultSecurityManager`,
 * and real `MCPIgnoreManager` over an in-memory MCP transport pair; only the
 * Obsidian `App` is faked.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inspect } from 'util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { App, TFile } from 'obsidian';
import { MCPServerPool } from '../../src/utils/mcp-server-pool';
import { OperationType, SecureObsidianAPI, SecurityError, VaultSecurityManager } from '../../src/security';
import type { SecuritySettings } from '../../src/security';
import { MCPIgnoreManager } from '../../src/security/mcp-ignore-manager';
import { Debug } from '../../src/utils/debug';

jest.mock('obsidian');

const PERMISSIVE: Partial<SecuritySettings> = {
  pathValidation: 'strict',
  permissions: { read: true, create: true, update: true, delete: true, move: true, rename: true, execute: true },
  blockedPaths: [],
  logSecurityEvents: false,
};

function mkFile(p: string): TFile {
  const f = new TFile();
  const w = f as unknown as { path: string; extension: string; name: string; basename: string };
  w.path = p;
  w.name = p.slice(p.lastIndexOf('/') + 1);
  const dot = w.name.lastIndexOf('.');
  w.extension = dot > 0 ? w.name.slice(dot + 1) : '';
  w.basename = dot > 0 ? w.name.slice(0, dot) : w.name;
  return f;
}

async function ignoreRules(content: string, enabled = true): Promise<MCPIgnoreManager> {
  const app = {
    vault: {
      adapter: {
        stat: async () => ({ mtime: 1, ctime: 1, size: content.length, type: 'file' as const }),
        read: async () => content,
      },
    },
  } as unknown as App;
  const manager = new MCPIgnoreManager(app);
  manager.setEnabled(enabled);
  await manager.loadIgnoreFile();
  return manager;
}

interface SetupOptions {
  active?: string | string[] | null;
  files?: string[];
  ignoreContent?: string | null;
  ignoreEnabled?: boolean;
  configDir?: string;
  basePath?: string;
  security?: Partial<SecuritySettings>;
}

interface VaultInfoPayload {
  vault: { name: string; path: string };
  activeFile: { name: string; path: string; basename: string; extension: string } | null;
  files: { total: number; markdown: number; attachments: number };
  plugin: { version: string; status: string; transport: string; sessionId: string };
  timestamp: string;
}

async function setup(opts: SetupOptions = {}) {
  const activeOpt = opts.active === undefined ? 'notes/today.md' : opts.active;
  const sequence = Array.isArray(activeOpt) ? [...activeOpt] : null;
  const current = () => {
    if (sequence) {
      const next = sequence.length > 1 ? sequence.shift()! : sequence[0];
      return mkFile(next);
    }
    return activeOpt === null ? null : mkFile(activeOpt as string);
  };

  const fileList = (opts.files ?? ['notes/today.md']).map(mkFile);
  const readSpy = jest.fn(async () => 'should not be read');
  const getActiveFileSpy = jest.fn(current);
  const getFilesSpy = jest.fn(() => fileList);
  const getMarkdownFilesSpy = jest.fn(() => fileList.filter(f => f.extension === 'md'));
  const getAllLoadedFilesSpy = jest.fn(() => fileList);

  const app = {
    vault: {
      configDir: opts.configDir ?? '.obsidian',
      adapter: { basePath: opts.basePath ?? '/test/vault' },
      getName: () => 'test-vault',
      getAbstractFileByPath: (p: string) => fileList.find(f => f.path === p) ?? null,
      read: readSpy,
      cachedRead: readSpy,
      getFiles: getFilesSpy,
      getMarkdownFiles: getMarkdownFilesSpy,
      getAllLoadedFiles: getAllLoadedFilesSpy,
    },
    fileManager: {
      trashFile: async () => undefined,
      renameFile: async () => undefined,
    },
    metadataCache: { getFileCache: () => ({}), resolvedLinks: {} },
    workspace: { getActiveFile: getActiveFileSpy, getLeaf: () => null },
  } as unknown as App;

  const ignoreManager = opts.ignoreContent === null
    ? undefined
    : await ignoreRules(
        opts.ignoreContent ?? ['private/', 'readonly:sources/**'].join('\n'),
        opts.ignoreEnabled ?? true
      );

  const plugin = {
    settings: { readOnlyMode: false },
    ignoreManager,
  };

  const api = new SecureObsidianAPI(app, undefined, plugin, opts.security ?? PERMISSIVE);
  const pool = new MCPServerPool(api, 8, plugin);

  const mcpServer = pool.getOrCreateServer('vault-info-session');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '0.0.1' });
  await client.connect(clientTransport);

  const readVaultInfo = async (): Promise<{ text: string; data: VaultInfoPayload }> => {
    const res = await client.readResource({ uri: 'obsidian://vault-info' });
    const entry = res.contents[0];
    const text = 'text' in entry ? entry.text : '';
    return { text, data: JSON.parse(text) as VaultInfoPayload };
  };

  const cleanup = async () => {
    await client.close();
    pool.shutdown();
  };

  return {
    api,
    pool,
    readSpy,
    getActiveFileSpy,
    getFilesSpy,
    getMarkdownFilesSpy,
    getAllLoadedFilesSpy,
    readVaultInfo,
    cleanup,
  };
}

const codeOf = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (err: unknown) => err);
  return e instanceof SecurityError ? e.code : e === null ? 'resolved' : `not a SecurityError: ${inspect(e)}`;
};

describe('obsidian://vault-info path checks (#362)', () => {
  describe('activeFile in obsidian://vault-info', () => {
    it('reports an ordinary active file (positive control) without reading its content', async () => {
      const { readVaultInfo, readSpy, cleanup } = await setup({ active: 'notes/today.md' });
      try {
        const { data } = await readVaultInfo();
        expect(data.activeFile).toEqual({
          name: 'today.md',
          path: 'notes/today.md',
          basename: 'today',
          extension: 'md',
        });
        expect(readSpy).not.toHaveBeenCalled();
      } finally {
        await cleanup();
      }
    });

    it('reports a readonly: active note because READ is permitted', async () => {
      const { readVaultInfo, cleanup } = await setup({ active: 'sources/paper.md' });
      try {
        const { data } = await readVaultInfo();
        expect(data.activeFile).toEqual({
          name: 'paper.md',
          path: 'sources/paper.md',
          basename: 'paper',
          extension: 'md',
        });
      } finally {
        await cleanup();
      }
    });

    it('returns activeFile: null when no file is active', async () => {
      const { readVaultInfo, cleanup } = await setup({ active: null });
      try {
        const { data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
      } finally {
        await cleanup();
      }
    });

    it('omits an .mcpignore-excluded active file and leaks none of its path or name', async () => {
      const { readVaultInfo, cleanup } = await setup({ active: 'private/diary.md' });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('private');
        expect(text).not.toContain('diary');
      } finally {
        await cleanup();
      }
    });

    it('omits the .mcpignore file itself when open in the editor', async () => {
      const { readVaultInfo, cleanup } = await setup({ active: '.mcpignore' });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('.mcpignore');
      } finally {
        await cleanup();
      }
    });

    it('omits a config-directory active file and leaks none of its path or name', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: '.obsidian/plugins/semantic-vault-mcp/data.json',
      });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('.obsidian');
        expect(text).not.toContain('data.json');
      } finally {
        await cleanup();
      }
    });

    it('follows a custom vault configDir rather than hard-coding .obsidian', async () => {
      const { readVaultInfo, cleanup } = await setup({
        configDir: '.my-config',
        active: '.my-config/snippets/secret.css',
      });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('.my-config');
        expect(text).not.toContain('secret.css');
      } finally {
        await cleanup();
      }
    });

    it('still omits a config-directory active file even with pathValidation disabled', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: '.obsidian/app.json',
        security: { ...PERMISSIVE, pathValidation: 'disabled' },
      });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('.obsidian');
        expect(text).not.toContain('app.json');
      } finally {
        await cleanup();
      }
    });

    it('omits an active file matching security blockedPaths', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'restricted/payroll.md',
        security: { ...PERMISSIVE, blockedPaths: ['restricted/*'] },
      });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('restricted');
        expect(text).not.toContain('payroll');
      } finally {
        await cleanup();
      }
    });

    it('omits activeFile when the active note switches to an excluded file mid-check', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: ['notes/today.md', 'private/diary.md'],
      });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('private');
        expect(text).not.toContain('diary');
      } finally {
        await cleanup();
      }
    });

    it('omits a symlinked active file that resolves into the config directory', async () => {
      const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'obsidian-mcp-vault-info-'));
      try {
        const configPath = path.join(tmpVault, '.obsidian');
        fs.mkdirSync(configPath, { recursive: true });
        fs.writeFileSync(path.join(configPath, 'app.json'), '{}');
        fs.symlinkSync(configPath, path.join(tmpVault, 'config-alias'));

        const { readVaultInfo, cleanup } = await setup({
          basePath: tmpVault,
          active: 'config-alias/app.json',
        });
        try {
          const { text, data } = await readVaultInfo();
          expect(data.activeFile).toBeNull();
          expect(text).not.toContain('config-alias');
          expect(text).not.toContain('app.json');
        } finally {
          await cleanup();
        }
      } finally {
        fs.rmSync(tmpVault, { recursive: true, force: true });
      }
    });
  });

  describe('SecureObsidianAPI.getActiveFileMetadata READ validation', () => {
    it('refuses an excluded active file with PATH_BLOCKED', async () => {
      const { api, cleanup } = await setup({ active: 'private/diary.md' });
      try {
        expect(await codeOf(api.getActiveFileMetadata())).toBe('PATH_BLOCKED');
      } finally {
        await cleanup();
      }
    });

    it('refuses a config-directory active file with CONFIG_DIR_PROTECTED', async () => {
      const { api, cleanup } = await setup({ active: '.obsidian/snippets/theme.css' });
      try {
        expect(await codeOf(api.getActiveFileMetadata())).toBe('CONFIG_DIR_PROTECTED');
      } finally {
        await cleanup();
      }
    });

    it('refuses with ACTIVE_FILE_CHANGED when the active file changes mid-check', async () => {
      const { api, cleanup } = await setup({ active: ['notes/today.md', 'private/diary.md'] });
      try {
        expect(await codeOf(api.getActiveFileMetadata())).toBe('ACTIVE_FILE_CHANGED');
      } finally {
        await cleanup();
      }
    });

    it('resolves metadata for an allowed active file (positive control)', async () => {
      const { api, cleanup } = await setup({ active: 'notes/today.md' });
      try {
        await expect(api.getActiveFileMetadata()).resolves.toEqual({
          name: 'today.md',
          path: 'notes/today.md',
          basename: 'today',
          extension: 'md',
        });
      } finally {
        await cleanup();
      }
    });

    it('refuses with ACTIVE_FILE_CHANGED when the active TFile.path is mutated in place during validation', async () => {
      const mutableFile = mkFile('notes/today.md');
      const app = {
        vault: {
          configDir: '.obsidian',
          adapter: { basePath: '/test/vault' },
          getName: () => 'test-vault',
          getFiles: () => [mutableFile],
        },
        workspace: {
          getActiveFile: () => mutableFile,
        },
      } as unknown as App;
      const api = new SecureObsidianAPI(app, undefined, { settings: { readOnlyMode: false } }, PERMISSIVE);

      // Mutate TFile.path in place during the microtask yield inside validateOperation.
      const validateSpy = jest.spyOn(
        (api as unknown as { security: VaultSecurityManager }).security,
        'validateOperation'
      ).mockImplementationOnce(async () => {
        (mutableFile as unknown as { path: string }).path = 'private/diary.md';
        return { type: 'read', path: 'notes/today.md', validatedAt: Date.now() } as never;
      });

      try {
        expect(await codeOf(api.getActiveFileMetadata())).toBe('ACTIVE_FILE_CHANGED');
      } finally {
        validateSpy.mockRestore();
      }
    });

    it('rethrows non-SecurityError from getActiveFileMetadata instead of swallowing it as activeFile: null', async () => {
      const spy = jest
        .spyOn(SecureObsidianAPI.prototype, 'getActiveFileMetadata')
        .mockRejectedValueOnce(new Error('unexpected workspace failure'));

      const { readVaultInfo, cleanup } = await setup({ active: 'notes/today.md' });
      try {
        await expect(readVaultInfo()).rejects.toThrow(/unexpected workspace failure/);
      } finally {
        spy.mockRestore();
        await cleanup();
      }
    });
  });

  describe('planted bypass check', () => {
    it('routes vault-info activeFile strictly through SecureObsidianAPI (not app.workspace directly)', async () => {
      // Plant a refusal at SecureObsidianAPI.getActiveFileMetadata while
      // app.workspace.getActiveFile() still returns an ordinary allowed note.
      // If vault-info bypassed SecureObsidianAPI to read app.workspace directly,
      // activeFile would leak 'notes/today.md' here instead of being omitted.
      const spy = jest
        .spyOn(SecureObsidianAPI.prototype, 'getActiveFileMetadata')
        .mockRejectedValueOnce(new SecurityError('planted refusal', 'PATH_BLOCKED'));

      const { readVaultInfo, getActiveFileSpy, cleanup } = await setup({ active: 'notes/today.md' });
      try {
        const { text, data } = await readVaultInfo();
        expect(spy).toHaveBeenCalledTimes(1);
        expect(getActiveFileSpy).toHaveBeenCalledTimes(0);
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('notes/today.md');
      } finally {
        spy.mockRestore();
        await cleanup();
      }
    });

    it('routes vault-info file counts strictly through SecureObsidianAPI (not app.vault directly)', async () => {
      const plantedCounts = { total: 99, markdown: 42, attachments: 57 };
      const spy = jest
        .spyOn(SecureObsidianAPI.prototype, 'getVaultFileCounts')
        .mockReturnValueOnce(plantedCounts);

      const {
        readVaultInfo,
        getFilesSpy,
        getMarkdownFilesSpy,
        getAllLoadedFilesSpy,
        cleanup,
      } = await setup({
        active: 'notes/today.md',
        files: ['notes/today.md', 'private/diary.md'],
      });
      try {
        const { data } = await readVaultInfo();
        expect(spy).toHaveBeenCalledTimes(1);
        expect(getFilesSpy).toHaveBeenCalledTimes(0);
        expect(getMarkdownFilesSpy).toHaveBeenCalledTimes(0);
        expect(getAllLoadedFilesSpy).toHaveBeenCalledTimes(0);
        expect(data.files).toEqual(plantedCounts);
      } finally {
        spy.mockRestore();
        await cleanup();
      }
    });
  });

  describe('file counts in obsidian://vault-info', () => {
    const VAULT_FILES = [
      'notes/today.md',
      'notes/diagram.png',
      'sources/paper.md',
      'private/diary.md',
      'private/passport.pdf',
      '.mcpignore',
      '.obsidian/app.json',
    ];

    it('excludes .mcpignore, config-dir, and .mcpignore-excluded files from counts while keeping readonly: files', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'notes/today.md',
        files: VAULT_FILES,
      });
      try {
        const { data } = await readVaultInfo();
        // Visible: notes/today.md, notes/diagram.png, sources/paper.md (readonly: is readable)
        // Excluded: private/diary.md, private/passport.pdf (.mcpignore), .mcpignore, .obsidian/app.json
        expect(data.files).toEqual({
          total: 3,
          markdown: 2,
          attachments: 1,
        });
      } finally {
        await cleanup();
      }
    });

    it('also excludes security blockedPaths from file counts', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'notes/today.md',
        files: ['notes/today.md', 'notes/pic.png', 'restricted/hr.md', 'restricted/doc.pdf'],
        security: { ...PERMISSIVE, blockedPaths: ['restricted/*'] },
      });
      try {
        const { data } = await readVaultInfo();
        expect(data.files).toEqual({
          total: 2,
          markdown: 1,
          attachments: 1,
        });
      } finally {
        await cleanup();
      }
    });

    it('counts previously excluded files when .mcpignore is disabled (still excluding .mcpignore and configDir)', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'notes/today.md',
        files: VAULT_FILES,
        ignoreEnabled: false,
      });
      try {
        const { data } = await readVaultInfo();
        // Visible: notes/today.md, notes/diagram.png, sources/paper.md, private/diary.md, private/passport.pdf
        // Still excluded: .mcpignore, .obsidian/app.json
        expect(data.files).toEqual({
          total: 5,
          markdown: 3,
          attachments: 2,
        });
      } finally {
        await cleanup();
      }
    });

    it('enforces sandboxMode with segment-boundary matching (rejecting sibling-prefix folders)', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'sandbox/ok.md',
        files: [
          'sandbox/ok.md',
          'sandbox/diagram.png',
          'sandbox-secret/diary.md',
          'sandbox-secret/photo.png',
          'other/note.md',
        ],
        security: { ...PERMISSIVE, sandboxMode: 'sandbox' },
      });
      try {
        const { data } = await readVaultInfo();
        expect(data.files).toEqual({
          total: 2,
          markdown: 1,
          attachments: 1,
        });
      } finally {
        await cleanup();
      }
    });

    it.each(['sandbox-secret/diary.md', 'Sandbox/diary.md'])('omits an active file outside the sandbox: %s', async active => {
      const { readVaultInfo, cleanup } = await setup({
        active,
        files: [active],
        security: { ...PERMISSIVE, sandboxMode: 'sandbox' },
      });
      try {
        const { data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(data.files.total).toBe(0);
      } finally {
        await cleanup();
      }
    });

    it('enforces allowedPaths in file counts', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'notes/today.md',
        files: ['notes/today.md', 'notes/pic.png', 'archive/old.md', 'other/secret.pdf'],
        security: { ...PERMISSIVE, allowedPaths: ['notes/*'] },
      });
      try {
        const { data } = await readVaultInfo();
        expect(data.files).toEqual({
          total: 2,
          markdown: 1,
          attachments: 1,
        });
      } finally {
        await cleanup();
      }
    });

    it('omits activeFile and counts zero files when permissions.read is false', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'notes/today.md',
        files: ['notes/today.md', 'notes/diagram.png'],
        security: {
          ...PERMISSIVE,
          permissions: {
            read: false,
            create: true,
            update: true,
            delete: true,
            move: true,
            rename: true,
            execute: true,
          },
        },
      });
      try {
        const { text, data } = await readVaultInfo();
        expect(data.activeFile).toBeNull();
        expect(text).not.toContain('today.md');
        expect(data.files).toEqual({
          total: 0,
          markdown: 0,
          attachments: 0,
        });
      } finally {
        await cleanup();
      }
    });

    it('excludes a custom vault configDir from file counts', async () => {
      const { readVaultInfo, cleanup } = await setup({
        configDir: '.my-config',
        active: 'notes/today.md',
        files: ['notes/today.md', '.my-config/app.json', '.my-config/snippets/theme.css', '.obsidian/note.md'],
      });
      try {
        const { data } = await readVaultInfo();
        expect(data.files).toEqual({
          total: 2,
          markdown: 2,
          attachments: 0,
        });
      } finally {
        await cleanup();
      }
    });

    it('keeps look-alike folders outside configDir (.obsidian-notes/a.md) in file counts', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'notes/today.md',
        files: ['notes/today.md', '.obsidian-notes/a.md', '.obsidian/app.json'],
      });
      try {
        const { data } = await readVaultInfo();
        expect(data.files).toEqual({
          total: 2,
          markdown: 2,
          attachments: 0,
        });
      } finally {
        await cleanup();
      }
    });

    it('keeps activeFile and file counts consistent when pathValidation is disabled', async () => {
      const { readVaultInfo, cleanup } = await setup({
        active: 'private/diary.md',
        files: ['notes/today.md', 'private/diary.md', 'restricted/hr.md', '.obsidian/app.json'],
        security: {
          ...PERMISSIVE,
          pathValidation: 'disabled',
          blockedPaths: ['restricted/*'],
        },
      });
      try {
        const { data } = await readVaultInfo();
        // With pathValidation disabled, validateOperation allows non-configDir paths
        // while still protecting configDir; file counts apply the exact same policy.
        expect(data.activeFile).toEqual({
          name: 'diary.md',
          path: 'private/diary.md',
          basename: 'diary',
          extension: 'md',
        });
        expect(data.files).toEqual({
          total: 3,
          markdown: 3,
          attachments: 0,
        });
      } finally {
        await cleanup();
      }
    });
  });

  describe('VaultSecurityManager.isPathReadable lexical validation and normalization', () => {
    function makeManager(settings: Partial<SecuritySettings> = {}, ignoreManager?: MCPIgnoreManager) {
      const app = {
        vault: {
          configDir: '.obsidian',
          adapter: { basePath: '/test/vault' },
        },
      } as unknown as App;
      return new VaultSecurityManager(app, { ...PERMISSIVE, ...settings }, ignoreManager);
    }

    it('rejects traversal, absolute, empty, whitespace, and null-byte paths', () => {
      const manager = makeManager();
      expect(manager.isPathReadable('../etc/passwd')).toBe(false);
      expect(manager.isPathReadable('/etc/passwd')).toBe(false);
      expect(manager.isPathReadable('notes/../../secret')).toBe(false);
      expect(manager.isPathReadable('')).toBe(false);
      expect(manager.isPathReadable('   ')).toBe(false);
      expect(manager.isPathReadable('notes/a\0b.md')).toBe(false);
      expect(manager.isPathReadable(null as unknown as string)).toBe(false);
    });

    it.each(['Ideas.../a.md', 'Wait..../b.md', 'TODO:/a.md', 'File: budget.md', '100%00.md', 'app:/x.md'])(
      'accepts the ordinary name %s, and still applies the rules to it', (path) => {
        expect(makeManager().isPathReadable(path)).toBe(true);
        expect(makeManager({ blockedPaths: [path] }).isPathReadable(path)).toBe(false);
      });

    it.each(['strict', 'disabled'] as const)('refuses a file: path with validation %s', (pathValidation) => {
      const manager = makeManager({ pathValidation });
      for (const path of ['file:/etc/passwd', 'file:etc/passwd', 'FILE:/etc/passwd', './file:/etc/passwd']) {
        expect({ path, readable: manager.isPathReadable(path) }).toEqual({ path, readable: false });
      }
    });

    it('blocks .mcpignore bypass forms (./.mcpignore and notes/../.mcpignore)', () => {
      const manager = makeManager();
      expect(manager.isPathReadable('./.mcpignore')).toBe(false);
      expect(manager.isPathReadable('notes/../.mcpignore')).toBe(false);
    });

    it('normalizes backslashes before checking blockedPaths', () => {
      const manager = makeManager({ blockedPaths: ['private/*'] });
      expect(manager.isPathReadable('private\\diary.md')).toBe(false);
      expect(manager.isPathReadable('notes\\today.md')).toBe(true);
    });

    it.each(['./private/a.md', 'notes/./../private/a.md', 'private\\a.md'])('blocks operations from and to %s', async (path) => {
      const manager = makeManager({ blockedPaths: ['private/*'] });
      const type = OperationType.MOVE;
      await expect(manager.validateOperation({ type, path, targetPath: 'notes/a.md' })).rejects.toThrow(SecurityError);
      await expect(manager.validateOperation({ type, path: 'notes/a.md', targetPath: path })).rejects.toThrow(SecurityError);
      await expect(manager.validateOperation({ type, path: 'notes/a.md', targetPath: 'notes/b.md' })).resolves.toBeDefined();
    });

    it('normalizes leading ./ before checking allowedPaths', () => {
      const manager = makeManager({ allowedPaths: ['notes/*'] });
      expect(manager.isPathReadable('./notes/today.md')).toBe(true);
      expect(manager.isPathReadable('./other/today.md')).toBe(false);
    });

    it('enforces sandboxMode segment boundaries with leading/trailing slashes', () => {
      const plain = makeManager({ sandboxMode: 'sandbox' });
      expect(plain.isPathReadable('sandbox/ok.md')).toBe(true);
      expect(plain.isPathReadable('sandbox-secret/diary.md')).toBe(false);

      const slashed = makeManager({ sandboxMode: '/sandbox/' });
      expect(slashed.isPathReadable('sandbox/ok.md')).toBe(true);
      expect(slashed.isPathReadable('sandbox-secret/diary.md')).toBe(false);
    });

    it('does not emit per-file Debug.log calls during isPathReadable checks', () => {
      const manager = makeManager({ blockedPaths: ['private/*'] });
      const debugSpy = jest.spyOn(Debug, 'log').mockImplementation(() => undefined);
      try {
        expect(manager.isPathReadable('notes/today.md')).toBe(true);
        expect(manager.isPathReadable('private/diary.md')).toBe(false);
        expect(debugSpy).not.toHaveBeenCalled();
      } finally {
        debugSpy.mockRestore();
      }
    });
  });
});
