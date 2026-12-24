/**
 * On desktop, Obsidian turns `file:/any/path` into a file object for that place
 * on disk. No operation may accept such a path, whatever comes before it, and
 * whether or not the user has set any path rules.
 *
 * The vault below behaves like Obsidian's: it resolves `file:` paths. It also
 * records every path it is asked for, because on Windows a mere lookup of
 * `file://server/share` can contact that server.
 *
 * Each action first runs with an ordinary path in the same parameter, which must
 * reach the vault. That proves the refusal is not caused by other parameters.
 */
import { App, TFile, TFolder } from 'obsidian';
import { isExternalPath } from '../../src/security/path-validator';
import { SecureObsidianAPI } from '../../src/security/secure-obsidian-api';
import { ContentBufferManager } from '../../src/utils/content-buffer';
import { ALL_OPERATIONS, createSemanticTools, getActionsForOperation } from '../../src/tools/semantic-tools';

const OUTSIDE = [
  'file:/etc/passwd', 'FILE:/etc/passwd', 'file:///etc/passwd', 'file:etc/passwd', 'file:C:/Users/me/x.md',
  'file://server/share/x.md', 'File:\\etc\\passwd',
  './file:/etc/passwd', ' file:/etc/passwd', '\u00a0file:/etc/passwd', '/file:/etc/passwd', '.\\file:/etc/passwd',
  'notes/../file:/etc/passwd', 'notes/./../file:/etc/passwd',
];

type Params = Record<string, unknown>;
const OLD = 'spot.md'; // exists
const NEW = 'fresh.md'; // does not

/** For each action: every parameter that takes a path, and an ordinary path that works there. */
const CALLS: Record<string, [ordinary: string, params: (path: string) => Params][]> = {
  'vault.list': [['notes', (directory) => ({ directory })], ['notes', (directory) => ({ directory, page: 1 })]],
  'vault.read': [[OLD, (path) => ({ path })], [OLD, (path) => ({ path, returnFullFile: true })]],
  'vault.fragments': [[OLD, (path) => ({ path, query: 'words' })]],
  'vault.create': [[NEW, (path) => ({ path, content: 'x' })]],
  'vault.replace': [[OLD, (path) => ({ path, content: 'x' })]],
  'vault.update': [[OLD, (path) => ({ path, content: 'x' })]],
  'vault.delete': [[OLD, (path) => ({ path })]],
  'vault.move': [
    [OLD, (path) => ({ path, destination: 'to.md' })],
    [NEW, (destination) => ({ path: 'note.md', destination })],
    [OLD, (destination) => ({ path: 'note.md', destination, overwrite: true })],
  ],
  'vault.rename': [[OLD, (path) => ({ path, newName: 'to.md' })], [NEW, (newName) => ({ path: 'note.md', newName })]],
  'vault.copy': [
    [OLD, (path) => ({ path, destination: 'to.md' })],
    [NEW, (destination) => ({ path: 'note.md', destination })],
  ],
  'vault.split': [
    [OLD, (path) => ({ path, splitBy: 'lines', linesPerFile: 1 })],
    ['notes', (outputDirectory) => ({ path: 'note.md', splitBy: 'lines', linesPerFile: 1, outputDirectory })],
  ],
  'vault.combine': [
    [OLD, (path) => ({ paths: ['note.md', path], destination: 'to.md' })],
    [NEW, (destination) => ({ paths: ['note.md', OLD], destination })],
  ],
  'vault.concatenate': [
    [OLD, (path1) => ({ path1, path2: 'note.md', mode: 'new', destination: 'to.md' })],
    [OLD, (path2) => ({ path1: 'note.md', path2, mode: 'new', destination: 'to.md' })],
    [OLD, (path1) => ({ path1, path2: 'note.md', mode: 'append' })],
    [NEW, (destination) => ({ path1: 'note.md', path2: OLD, mode: 'new', destination })],
  ],
  'edit.window': [[OLD, (path) => ({ path, oldText: 'words', newText: 'x' })]],
  'edit.append': [[OLD, (path) => ({ path, content: 'x' })]],
  'edit.patch': [[OLD, (path) => ({ path, operation: 'replace', oldText: 'words', newText: 'x' })]],
  'edit.at_line': [[OLD, (path) => ({ path, lineNumber: 1, mode: 'after', content: 'x' })]],
  'edit.from_buffer': [[OLD, (path) => ({ path, oldText: 'words' })]],
  'view.file': [[OLD, (path) => ({ path })]],
  'view.window': [[OLD, (path) => ({ path, lineNumber: 1 })]],
  'view.open_in_obsidian': [[OLD, (path) => ({ path })]],
  'graph.traverse': [[OLD, (sourcePath) => ({ sourcePath })]],
  'graph.neighbors': [[OLD, (sourcePath) => ({ sourcePath })]],
  'graph.path': [
    [OLD, (sourcePath) => ({ sourcePath, targetPath: 'note.md' })],
    [OLD, (targetPath) => ({ sourcePath: 'note.md', targetPath })],
  ],
  'graph.statistics': [[OLD, (sourcePath) => ({ sourcePath })]],
  'graph.backlinks': [[OLD, (sourcePath) => ({ sourcePath })]],
  'graph.forwardlinks': [[OLD, (sourcePath) => ({ sourcePath })]],
  'graph.search-traverse': [[OLD, (startPath) => ({ startPath, searchQuery: 'words', scoreThreshold: 0 })]],
  'graph.advanced-traverse': [[OLD, (startPath) => ({ startPath, searchQueries: ['words'], scoreThreshold: 0 })]],
  'graph.tag-traverse': [[OLD, (startPath) => ({ startPath, searchQuery: 'words', scoreThreshold: 0 })]],
  'graph.tag-analysis': [[OLD, (startPath) => ({ startPath })]],
  'graph.shared-tags': [
    [OLD, (startPath) => ({ startPath, targetPath: 'note.md' })],
    [OLD, (targetPath) => ({ startPath: 'note.md', targetPath })],
  ],
  'dataview.query': [
    ['data.csv', (path) => ({ query: `TABLE c FROM csv("${path}")` })],
    ['notes', (path) => ({ query: `LIST FROM "${path}"` })],
    [OLD, (path) => ({ query: `LIST FROM "${path}"` })],
  ],
  'dataview.list': [['notes', (path) => ({ source: `"${path}"` })]],
  'bases.read': [['all.base', (path) => ({ path })]],
  'bases.query': [['all.base', (path) => ({ path })]],
  'bases.view': [['all.base', (path) => ({ path, viewName: 'v' })]],
  'bases.export': [['all.base', (path) => ({ path, format: 'csv' })]],
  'bases.create': [['new.base', (path) => ({ path, config: { views: [{ type: 'table', name: 'v' }] } })]],
};

const TAKES_NO_PATH: Record<string, string> = {
  'vault.search': 'searches the vault index', 'view.active': 'uses the open note', 'workflow.suggest': 'gives advice',
  'system.info': 'describes the server', 'system.commands': 'lists commands', 'system.execute': 'takes a command id',
  'system.fetch_web': 'has its own URL checks', 
  'dataview.metadata': "looks the path up in Dataview's memory", 'dataview.validate': 'checks syntax only',
  'dataview.status': 'describes the plugin', 'bases.list': 'takes no path',
};

function setUp(pathValidation: 'strict' | 'disabled' = 'strict') {
  const asked: string[] = [];
  const ask = (path: string) => { asked.push(path); };
  const file = (path: string) => Object.assign(Object.create(TFile.prototype), {
    path, name: path.split('/').pop(), basename: path.replace(/\.\w+$/, ''), extension: path.split('.').pop(),
    stat: { size: 1, ctime: 0, mtime: 0 },
  }) as TFile;
  const files = ['note.md', OLD, 'all.base', 'data.csv'].map(file);
  const notes = Object.assign(Object.create(TFolder.prototype), { path: 'notes', name: 'notes', children: [] }) as TFolder;
  const resolve = (path: string) => {
    ask(path);
    if (/^file:/i.test(path)) return file(path);
    return path === 'notes' ? notes : files.find((f) => f.path === path) ?? null;
  };
  const use = async (f: TFile) => {
    ask(f.path);
    return f.extension === 'base' ? 'views:\n  - type: table\n    name: v\n' : 'words\nmore #tag words\n';
  };
  // A getter for each source, so that reading a note's links counts as reaching it.
  const resolvedLinks = Object.defineProperties({}, Object.fromEntries(files.map(({ path }) => [path, {
    enumerable: true, get: () => { ask(path); return {}; },
  }])));
  const index = {
    pages: new Map(), links: { getInverse: () => new Set() }, metadataCache: { resolvedLinks: {}, getFirstLinkpathDest: () => null },
    // As in Dataview's PrefixIndex, which passes the text of the query to the vault.
    prefix: {
      get: (path: string) => { resolve(path || '/'); return new Set<string>(); },
      pathExists: (path: string) => resolve(path || '/') !== null,
      nodeExists: (path: string) => resolve(path || '/') instanceof TFolder,
    },
    csv: { get: async (path: string) => { ask(path); return { successful: true, value: [] }; } },
  };
  const dataview = {
    index,
    async query(this: { index: typeof index; pages(source: string): unknown }, dql: string) {
      const csv = /csv\("(.+)"\)/.exec(dql)?.[1];
      if (csv) await this.index.csv.get(csv);
      else this.pages(dql.replace('LIST FROM ', ''));
      return { successful: true, value: { type: 'list', values: [] } };
    },
    pages(this: { index: typeof index }, source: string) {
      const path = source.slice(1, -1);
      const { prefix } = this.index;
      if (prefix.nodeExists(path)) prefix.get(path);
      else if (!prefix.pathExists(path)) prefix.pathExists(`${path}.md`);
      return { length: 0, array: () => [] };
    },
  };
  const app = {
    vault: {
      configDir: '.obsidian', adapter: { basePath: '/test/vault' }, getName: () => 'Test', getRoot: () => notes,
      getAbstractFileByPath: resolve, getFileByPath: resolve, getFiles: () => files,
      getMarkdownFiles: () => files.filter((f) => f.extension === 'md'),
      getAllLoadedFiles: () => files, read: use, cachedRead: use, readBinary: use, modify: use,
      create: async (path: string) => { ask(path); return file(path); }, createFolder: async (path: string) => ask(path),
    },
    fileManager: { renameFile: async (f: TFile, path: string) => { ask(f.path); ask(path); }, trashFile: use },
    metadataCache: {
      getFileCache: (f: TFile) => { ask(f.path); return { tags: [{ tag: '#tag' }] }; }, resolvedLinks, unresolvedLinks: {},
      getFirstLinkpathDest: resolve,
    },
    workspace: { getActiveFile: () => null, getLeaf: () => ({ openFile: use }) },
    plugins: {
      enabledPlugins: new Set(['dataview']), manifests: { dataview: { version: '0.5.68' } },
      plugins: { dataview: { manifest: { version: '0.5.68' }, api: dataview } },
    },
  } as unknown as App;
  const api = new SecureObsidianAPI(app, undefined, { settings: {} }, {
    pathValidation, blockedPaths: [], logSecurityEvents: false,
    permissions: { read: true, create: true, update: true, delete: true, move: true, rename: true, execute: true },
  });
  return { api, asked, tools: createSemanticTools(api) };
}

/** Every path the vault was asked for during one call. */
async function pathsAskedFor(key: string, params: Params, validation: 'strict' | 'disabled'): Promise<string[]> {
  const { api, tools, asked } = setUp(validation);
  const [operation, action] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)];
  const tool = tools.find((t) => t.name === operation);
  if (!tool) throw new Error(`No tool for ${operation}`);
  if (key === 'edit.from_buffer') ContentBufferManager.getInstance().store('x', undefined, { searchText: 'words' });
  asked.length = 0;
  await tool.handler(api, { action, ...params }).catch(() => undefined);
  return asked;
}

describe('paths outside the vault', () => {
  it.each(OUTSIDE.filter((path) => !path.startsWith('notes/')))('recognises %j', (path) => {
    expect(isExternalPath(path)).toBe(true);
  });

  it.each([
    'note.md', 'Meeting: notes.md', 'a/file: draft.md', 'profile:x.md', 'files/x.md', 'Q: why/a.md',
    'File: budget.md', 'TODO:/a.md', 'app:/x',
  ])('leaves the ordinary name %j alone', (path) => {
    expect(isExternalPath(path)).toBe(false);
  });

  it('covers every shipped action', () => {
    const shipped = ALL_OPERATIONS.flatMap((op) => getActionsForOperation(op).map((action) => `${op}.${action}`));
    expect([...Object.keys(CALLS), ...Object.keys(TAKES_NO_PATH)].sort()).toEqual(shipped.sort());
  });

  const calls = Object.entries(CALLS).flatMap(([key, list]) =>
    list.map(([ordinary, params]) => ({ key, ordinary, params, slot: JSON.stringify(params('…')) })));

  describe.each(['strict', 'disabled'] as const)('with path validation %s', (validation) => {
    it.each(calls)('$key $slot reaches the vault with an ordinary path', async ({ key, ordinary, params }) => {
      const asked = await pathsAskedFor(key, params(ordinary), validation);
      expect(asked.some((path) => path === ordinary || path.startsWith(`${ordinary}/`))).toBe(true);
    });

    it.each(calls)('$key $slot never asks for an outside path', async ({ key, params }) => {
      // With validation off, a path is used as given. Obsidian then sees `notes/…`, which is in the vault.
      for (const outside of OUTSIDE.filter((path) => validation === 'strict' || !path.startsWith('notes/'))) {
        const asked = await pathsAskedFor(key, params(outside), validation);
        expect({ outside, asked: asked.filter((path) => /file:/i.test(path)) }).toEqual({ outside, asked: [] });
      }
    });
  });
});
