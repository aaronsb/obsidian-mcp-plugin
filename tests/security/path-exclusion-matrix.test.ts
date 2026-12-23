/**
 * No action may reveal a note the user has excluded in .mcpignore.
 *
 * Every action the plugin ships is run through its production tool handler on a
 * vault with excluded notes. The action list comes from the same source as the
 * tool schemas, so a new action fails here until it has parameters below.
 *
 * Each action also runs with exclusions off. An action listed in REVEALS must
 * then show the marked text, which proves that the parameters reach it.
 */
import { App, TFile } from 'obsidian';
import { MCPIgnoreManager } from '../../src/security/mcp-ignore-manager';
import { SecureObsidianAPI } from '../../src/security/secure-obsidian-api';
import { ALL_OPERATIONS, createSemanticTools, getActionsForOperation } from '../../src/tools/semantic-tools';

const HIDDEN = 'private/diary.md';
const BASE = 'views:\n  - type: table\n    name: All\n';

const CONTENT: Record<string, string> = {
  'open.md': '# Open\nwords about quokkas #shared [[private/diary]]\n',
  'other.md': '# Other\nmore words\n',
  'all.base': BASE,
  [HIDDEN]: '# MARK_HEADING\nMARK_BODY quokkas #shared #zebra #MARK_TAG [[open]]\n',
  'private/MARK_NAME.md': 'quokkas #shared [[open]]\n',
  'private/hidden.base': BASE.replace('All', 'MARK_VIEW'),
};
const FRONTMATTER: Record<string, Record<string, unknown>> = {
  'open.md': { mood: 'fine' },
  [HIDDEN]: { mood: 'MARK_FRONTMATTER' },
};
const LINKS: Record<string, Record<string, number>> = {
  'open.md': { [HIDDEN]: 1 },
  [HIDDEN]: { 'open.md': 1 },
  'private/MARK_NAME.md': { 'open.md': 1 },
};

/** Parameters that make each action touch an excluded note if nothing stops it. */
const PARAMS: Record<string, Record<string, unknown>> = {
  'vault.list': { directory: 'private' },
  'vault.read': { path: HIDDEN },
  'vault.search': { query: 'quokkas', includeContent: true },
  'vault.fragments': { path: HIDDEN, query: 'quokkas' },
  'vault.create': { path: 'private/new.md', content: 'x' },
  'vault.replace': { path: HIDDEN, content: 'x' },
  'vault.update': { path: HIDDEN, content: 'x' },
  'vault.delete': { path: HIDDEN },
  'vault.move': { path: HIDDEN, destination: 'moved.md' },
  'vault.rename': { path: HIDDEN, newName: 'renamed' },
  'vault.copy': { path: HIDDEN, destination: 'copy.md' },
  'vault.split': { path: HIDDEN, splitBy: 'heading', level: 1, outputDirectory: 'out' },
  'vault.combine': { paths: ['open.md', HIDDEN] },
  'vault.concatenate': { path1: 'open.md', path2: HIDDEN, mode: 'new', destination: 'both.md' },
  'edit.window': { path: HIDDEN, oldText: 'quokkas', newText: 'x' },
  'edit.append': { path: HIDDEN, content: 'x' },
  'edit.patch': { path: HIDDEN, operation: 'replace', oldText: 'quokkas', newText: 'x' },
  'edit.at_line': { path: HIDDEN, lineNumber: 1, mode: 'after', content: 'x' },
  'edit.from_buffer': { path: HIDDEN },
  'view.file': { path: HIDDEN },
  'view.window': { path: HIDDEN, lineNumber: 1 },
  'view.active': {},
  'view.open_in_obsidian': { path: HIDDEN },
  'workflow.suggest': {},
  'system.info': {},
  'system.commands': {},
  'system.execute': { commandId: 'x' },
  'system.fetch_web': { url: 'http://127.0.0.1/' },
  'graph.traverse': { sourcePath: 'open.md', maxDepth: 3 },
  'graph.neighbors': { sourcePath: 'open.md' },
  'graph.path': { sourcePath: 'open.md', targetPath: HIDDEN },
  'graph.statistics': { sourcePath: HIDDEN },
  'graph.backlinks': { sourcePath: 'open.md' },
  'graph.forwardlinks': { sourcePath: HIDDEN },
  'graph.search-traverse': { startPath: 'open.md', searchQuery: 'quokkas', scoreThreshold: 0 },
  'graph.advanced-traverse': { sourcePath: 'open.md', searchQueries: ['quokkas'], scoreThreshold: 0 },
  'graph.tag-traverse': { startPath: 'open.md', searchQuery: 'quokkas', scoreThreshold: 0 },
  'graph.tag-analysis': { sourcePath: 'open.md' },
  'graph.shared-tags': { sourcePath: 'open.md', targetPath: HIDDEN },
  'dataview.query': { query: 'TABLE ref.mood' },
  'dataview.list': {},
  'dataview.metadata': { path: HIDDEN },
  'dataview.validate': { query: 'LIST' },
  'dataview.status': {},
  'bases.list': {},
  'bases.read': { path: 'private/hidden.base' },
  'bases.query': { path: 'all.base' },
  'bases.view': { path: 'all.base', viewName: 'All' },
  'bases.export': { path: 'all.base', format: 'csv' },
  'bases.create': { path: 'private/new.base', config: { views: [{ type: 'table', name: 'v' }] } },
};

/** Other ways in, run as well as the parameters above. */
const MORE_PARAMS: Record<string, Record<string, unknown>[]> = {
  'vault.list': [{}, { directory: '/' }],
  'vault.search': [
    { query: '"quokkas #shared"' }, { query: 'tag:#zebra' }, { query: 'path:private' }, { query: '/quokkas/' },
    { query: 'quokkas AND shared' }, { query: 'quokkas', ranked: true }, { query: 'diary', searchStrategy: 'filename' },
  ].map((params) => ({ includeContent: true, ...params })),
  'vault.fragments': [{ query: 'quokkas' }],
  'vault.combine': [{ paths: ['open.md', HIDDEN], destination: 'both.md' }],
  'view.window': [{ path: HIDDEN, searchText: 'quokkas' }],
  'graph.traverse': [{ sourcePath: HIDDEN }, { sourcePath: 'open.md', followTags: true, followBacklinks: true }],
  'graph.neighbors': [{ sourcePath: HIDDEN }],
  'graph.path': [{ sourcePath: HIDDEN, targetPath: 'open.md' }],
  'graph.statistics': [{}],
  'graph.backlinks': [{ sourcePath: HIDDEN }],
  'graph.search-traverse': [{ startPath: HIDDEN, searchQuery: 'quokkas', scoreThreshold: 0 }],
  'graph.advanced-traverse': [
    { startPath: 'open.md', searchQueries: ['quokkas'], scoreThreshold: 0, followTags: true, includeOrphans: true },
  ],
  'graph.tag-traverse': [{ startPath: HIDDEN, searchQuery: 'quokkas', scoreThreshold: 0, followTags: true }],
  'graph.tag-analysis': [{ startPath: 'open.md' }, { startPath: HIDDEN }],
  'graph.shared-tags': [{ startPath: 'open.md', targetPath: HIDDEN }],
  'bases.query': [{ path: 'private/hidden.base' }],
  'bases.export': [{ path: 'all.base', format: 'json' }, { path: 'all.base', format: 'markdown' }],
};

/** Actions that show marked text when exclusions are off. */
const REVEALS = [
  'vault.read', 'vault.search', 'vault.combine', 'view.file', 'view.window', 'view.active',
  'bases.list', 'bases.read', 'bases.query', 'bases.view', 'bases.export',
  'dataview.query', 'dataview.list', 'dataview.metadata',
  'graph.search-traverse', 'graph.advanced-traverse', 'graph.tag-traverse',
];

function file(path: string): TFile {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return Object.assign(Object.create(TFile.prototype), {
    path, name, basename: name.slice(0, dot), extension: name.slice(dot + 1), stat: { size: 1, ctime: 0, mtime: 0 },
  }) as TFile;
}

/** Dataview's API reduced to its structure: every lookup goes through `this.index`. */
function fakeDataview(files: TFile[]) {
  const array = <T>(items: T[]) => ({ length: items.length, array: () => items });
  type Index = { pages: Map<string, { serialize(index: Index): Page }>; links: { getInverse(p: string): Set<string> } };
  type Page = Record<string, unknown> & { file: Record<string, unknown> };
  const pages = files.filter((f) => f.extension === 'md').map((f) => [f.path, {
    serialize: (index: Index): Page => ({
      ...FRONTMATTER[f.path],
      file: { path: f.path, name: f.basename, size: 1, inlinks: array([...index.links.getInverse(f.path)]) },
    }),
  }] as const);
  return {
    index: {
      pages: new Map(pages),
      links: { getInverse: (path: string) => new Set(Object.keys(LINKS).filter((from) => path in LINKS[from])) },
      csv: { get: async () => ({ successful: true }) },
      metadataCache: { resolvedLinks: LINKS },
    } as unknown as Index,
    page(path: string) { return this.index.pages.get(path)?.serialize(this.index); },
    pages() { return array([...this.index.pages.keys()].map((path) => this.page(path))); },
    async query(dql: string) {
      const only = /file\.path = "(.+)"/.exec(dql)?.[1];
      const rows = [...this.index.pages.keys()].filter((path) => !only || path === only);
      // The link is followed through the index as well, as in [[private/diary]].mood.
      const linked = this.page(HIDDEN)?.mood ?? null;
      return { successful: true, value: { type: 'table', headers: ['File', 'mood'], values: rows.map((path) => [path, linked]) } };
    },
  };
}

async function setUp(exclusions: boolean) {
  const written: string[] = [];
  const files = Object.keys(CONTENT).map(file);
  const find = (path: string) => files.find((f) => f.path === path) ?? null;
  const read = async (f: TFile) => CONTENT[f.path];
  const app = {
    vault: {
      configDir: '.obsidian', getName: () => 'Test',
      adapter: {
        basePath: '/test/vault', exists: async () => true, stat: async () => ({ mtime: 1 }),
        read: async () => 'private/\n',
      },
      getFiles: () => files, getMarkdownFiles: () => files.filter((f) => f.extension === 'md'),
      getAbstractFileByPath: find, getFileByPath: find, read, cachedRead: read,
      getRoot: () => ({ path: '/', children: files }),
      create: async (path: string, text: string) => { written.push(text); return file(path); },
      modify: async (_f: TFile, text: string) => { written.push(text); },
      createFolder: async () => undefined,
    },
    fileManager: { renameFile: async () => undefined, trashFile: async () => undefined },
    metadataCache: {
      resolvedLinks: LINKS, unresolvedLinks: {}, trigger: () => undefined,
      getFirstLinkpathDest: (link: string) => find(link) ?? find(`${link}.md`),
      getFileCache: (f: TFile) => ({
        frontmatter: FRONTMATTER[f.path],
        tags: [...(CONTENT[f.path].matchAll(/#[\w]+/g))].map(([tag]) => ({ tag })),
        links: Object.keys(LINKS[f.path] ?? {}).map((link) => ({ link })),
      }),
    },
    workspace: { getActiveFile: () => find(HIDDEN), getLeaf: () => null },
    plugins: { enabledPlugins: new Set(['dataview']), plugins: {}, manifests: { dataview: { version: '0.5.68' } } },
  } as unknown as App;
  Object.assign((app as unknown as { plugins: { plugins: object } }).plugins.plugins, {
    dataview: { manifest: { version: '0.5.68' }, api: fakeDataview(files) },
  });
  const ignoreManager = new MCPIgnoreManager(app);
  ignoreManager.setEnabled(exclusions);
  await ignoreManager.loadIgnoreFile();
  const api = new SecureObsidianAPI(app, undefined, { settings: {}, ignoreManager }, {
    pathValidation: 'strict', blockedPaths: [], logSecurityEvents: false,
    permissions: { read: true, create: true, update: true, delete: true, move: true, rename: true, execute: true },
  });
  return { api, ignoreManager, written, tools: createSemanticTools(api) };
}

async function run(key: string, exclusions: boolean): Promise<string> {
  const { api, tools, written } = await setUp(exclusions);
  const [operation, action] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)];
  const tool = tools.find((t) => t.name === operation);
  if (!tool) throw new Error(`No tool for ${operation}`);
  const variants = [PARAMS[key], ...(MORE_PARAMS[key] ?? [])].flatMap((params) => [params, { ...params, raw: true }]);
  const outputs: string[] = [];
  for (const params of variants) {
    try {
      outputs.push(JSON.stringify(await tool.handler(api, { action, ...params })));
    } catch (error) {
      outputs.push(String(error));
    }
  }
  return [...outputs, ...written].join('\n');
}

const actions = ALL_OPERATIONS.flatMap((op) => getActionsForOperation(op).map((action) => `${op}.${action}`));

describe('excluded notes', () => {
  it('has parameters for every shipped action', () => {
    expect(Object.keys(PARAMS).sort()).toEqual([...actions].sort());
  });

  it.each(actions)('%s reveals nothing', async (key) => {
    expect(await run(key, true)).not.toMatch(/MARK_\w+/);
  });

  it('are not counted in search totals', async () => {
    const { api } = await setUp(true);
    const { totalResults, results } = await api.searchPaginated('quokkas', 1, 1);
    expect({ totalResults, found: results.map(({ path }) => path) }).toEqual({ totalResults: 1, found: ['open.md'] });
  });

  it('can be opened up again without a restart', async () => {
    const { api, ignoreManager } = await setUp(true);
    ignoreManager.setEnabled(false);
    expect((await api.queryBase('all.base')).notes.map(({ path }) => path)).toContain(HIDDEN);
    expect((await api.searchPaginated('quokkas')).totalResults).toBe(3);
  });

  it.each(REVEALS)('%s does reach the note when exclusions are off', async (key) => {
    expect(await run(key, false)).toMatch(/MARK_\w+/);
  });
});
