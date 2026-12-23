/**
 * On desktop, Obsidian turns `file:/any/path` into a file object for that place
 * on disk. No operation may accept such a path, whatever comes before it, and
 * whether or not the user has set any path rules.
 *
 * The vault below behaves like Obsidian's: it resolves `file:` paths.
 */
import { App, TFile } from 'obsidian';
import { isExternalPath } from '../../src/security/path-validator';
import { SecureObsidianAPI } from '../../src/security/secure-obsidian-api';
import { createSemanticTools, getActionsForOperation } from '../../src/tools/semantic-tools';

const OUTSIDE = [
  'file:/etc/passwd', 'FILE:/etc/passwd', 'file:///etc/passwd', 'file:etc/passwd', 'file:C:/Users/me/x.md',
  './file:/etc/passwd', ' file:/etc/passwd', '\u00a0file:/etc/passwd', '/file:/etc/passwd', '.\\file:/etc/passwd',
  'notes/../file:/etc/passwd', 'notes/./../file:/etc/passwd', 'app:/x', 'http:/example.com/x',
];

function setUp(pathValidation: 'strict' | 'disabled' = 'strict') {
  const touched: string[] = [];
  const file = (path: string) => Object.assign(Object.create(TFile.prototype), {
    path, name: 'x.md', basename: 'x', extension: 'md', stat: { size: 1, ctime: 0, mtime: 0 },
  });
  const inside = file('note.md');
  const use = (f: TFile) => { if (/file:|:\//i.test(f.path)) touched.push(f.path); return Promise.resolve('OUTSIDE_TEXT words'); };
  const resolve = (path: string) => (path === 'note.md' ? inside : /^file:|^\w+:\//i.test(path) ? file(path) : null);
  const app = {
    vault: {
      configDir: '.obsidian', adapter: { basePath: '/test/vault' }, getName: () => 'Test',
      getAbstractFileByPath: resolve, getFileByPath: resolve, getFiles: () => [inside], getMarkdownFiles: () => [inside],
      getAllLoadedFiles: () => [inside], read: use, cachedRead: use, readBinary: use, modify: use,
      create: (path: string) => use(file(path)), createFolder: () => Promise.resolve(),
    },
    fileManager: { renameFile: use, trashFile: use },
    metadataCache: { getFileCache: () => ({}), resolvedLinks: {}, getFirstLinkpathDest: resolve },
    workspace: { getActiveFile: () => null, getLeaf: () => ({ openFile: use }) },
  } as unknown as App;
  const api = new SecureObsidianAPI(app, undefined, { settings: {} }, {
    pathValidation, blockedPaths: [], logSecurityEvents: false,
    permissions: { read: true, create: true, update: true, delete: true, move: true, rename: true, execute: true },
  });
  return { api, touched, tools: createSemanticTools(api) };
}

describe('paths outside the vault', () => {
  it.each(OUTSIDE.filter((path) => !path.startsWith('notes/')))('recognises %j', (path) => {
    expect(isExternalPath(path)).toBe(true);
  });

  it.each(['note.md', 'Meeting: notes.md', 'a/file: draft.md', 'profile:x.md', 'files/x.md', 'Q: why/a.md'])(
    'leaves the ordinary name %j alone', (path) => {
      expect(isExternalPath(path)).toBe(false);
    });

  const actions = ['vault', 'edit', 'view', 'graph', 'bases']
    .flatMap((op) => getActionsForOperation(op).map((action) => [op, action] as const));

  it.each(actions)('%s.%s never touches one', async (op, action) => {
    for (const validation of ['strict', 'disabled'] as const) {
      // With validation off, a path is used as given. Obsidian then sees `notes/…`, which is in the vault.
      for (const outside of OUTSIDE.filter((path) => validation === 'strict' || !path.startsWith('notes/'))) {
        const { api, tools, touched } = setUp(validation);
        const tool = tools.find((t) => t.name === op);
        if (!tool) throw new Error(`No tool for ${op}`);
        const common = {
          action, content: 'x', oldText: 'words', newText: 'y', operation: 'append', lineNumber: 1, mode: 'after',
          query: 'words', searchQuery: 'words', searchQueries: ['words'], scoreThreshold: 0, newName: 'renamed.md',
          overwrite: true, splitBy: 'lines', config: { views: [{ type: 'table', name: 'v' }] }, format: 'csv',
        };
        const calls = [
          { path: outside, path1: outside, path2: 'note.md', paths: [outside, 'note.md'], destination: 'copy.md',
            sourcePath: outside, startPath: outside, targetPath: 'note.md', directory: outside },
          { path: 'note.md', path1: 'note.md', path2: outside, paths: ['note.md', outside], destination: outside,
            sourcePath: 'note.md', startPath: 'note.md', targetPath: outside, outputDirectory: outside, newName: outside },
        ];
        for (const params of calls) {
          await tool.handler(api, { ...common, ...params }).catch(() => undefined);
        }
        expect({ validation, outside, touched }).toEqual({ validation, outside, touched: [] });
      }
    }
  });
});
