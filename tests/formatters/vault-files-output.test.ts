/**
 * vault split, copy, move and rename -> formatters. Only the vault is stubbed, so
 * the formatters get exactly what the operations return (#402).
 */
import { App, TFile, TFolder } from 'obsidian';
import { formatResponse } from '../../src/formatters';
import { SemanticRouter } from '../../src/semantic/router';
import { ObsidianAPI } from '../../src/utils/obsidian-api';

function vaultWith(contents: Record<string, string>) {
  const entries = new Map<string, TFile | TFolder>();
  const folder = (path: string): TFolder => {
    const found = entries.get(path);
    if (found instanceof TFolder) return found;
    const made = Object.assign(Object.create(TFolder.prototype), { path, name: path.split('/').pop(), children: [] }) as TFolder;
    entries.set(path, made);
    return made;
  };
  const add = (path: string, text: string): TFile => {
    const name = path.split('/').pop() ?? path;
    const file = Object.assign(Object.create(TFile.prototype), {
      path, name, basename: name.replace(/\.\w+$/, ''), extension: name.split('.').pop(), stat: { size: text.length, ctime: 0, mtime: 0 },
    }) as TFile;
    entries.set(path, file);
    folder(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/').children.push(file);
    contents[path] = text;
    return file;
  };
  for (const [path, text] of Object.entries(contents)) add(path, text);
  const read = async (file: TFile) => {
    if (contents[file.path] === 'UNREADABLE') throw new Error('cannot read');
    return contents[file.path];
  };
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => entries.get(path) ?? null, getFileByPath: (path: string) => entries.get(path) ?? null,
      getFiles: () => [...entries.values()].filter((entry) => entry instanceof TFile),
      read, cachedRead: read, create: async (path: string, text: string) => add(path, text),
      createFolder: async (path: string) => folder(path),
    },
    fileManager: { renameFile: async () => undefined },
    metadataCache: { getFileCache: () => ({}), resolvedLinks: {} },
  } as unknown as App;
  const router = new SemanticRouter(new ObsidianAPI(app), app);
  return async (action: string, params: Record<string, unknown>) => {
    const response = await router.route({ operation: 'vault', action, params });
    expect(response.error).toBeUndefined();
    const text = formatResponse('vault', action, response.result);
    expect(text).not.toMatch(/Formatter error|undefined/);
    return text;
  };
}

describe('readable output of the vault file operations', () => {
  it('split lists the created files by path', async () => {
    const vault = vaultWith({ 'notes/long.md': 'one\ntwo\nthree' });
    const text = await vault('split', { path: 'notes/long.md', splitBy: 'lines', linesPerFile: 2 });
    expect(text).toContain('Split: notes/long.md');
    expect(text).toContain('2 files');
    expect(text).toContain('- notes/long-001.md (2 lines)\n- notes/long-002.md (1 line)');
  });

  it('copy of a folder names the destination and what was left out', async () => {
    const vault = vaultWith({ 'work/a.md': 'a', 'work/b.md': 'UNREADABLE' });
    const text = await vault('copy', { path: 'work', destination: 'archive' });
    expect(text).toMatch(/To\W+archive/);
    expect(text).toMatch(/Files copied\W+1/);
    expect(text).toContain('Not copied (1)\n- work/b.md');
  });

  it.each([
    ['copy', { destination: 'to.md' }, 'Successfully copied.'],
    ['move', { destination: 'to.md' }, 'Successfully moved.'],
    ['rename', { newName: 'to.md' }, 'Successfully renamed.'],
  ])('%s of a note names both paths', async (action, params, outcome) => {
    const text = await vaultWith({ 'a.md': 'a' })(action, { path: 'a.md', ...params });
    expect(text).toMatch(/From\W+a\.md/);
    expect(text).toMatch(/To\W+to\.md/);
    expect(text).toContain(outcome);
    expect(text).not.toContain('Not copied');
  });
});
