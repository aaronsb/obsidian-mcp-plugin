/**
 * vault split, copy, move and rename -> formatters. Only the vault is stubbed, so
 * the formatters get exactly what the operations return (#402).
 */
import { App, TFile, TFolder } from 'obsidian';
import { formatResponse } from '../../src/formatters';
import { SemanticRouter } from '../../src/semantic/router';
import { SecurityError } from '../../src/security';
import { ObsidianAPI } from '../../src/utils/obsidian-api';

function vaultWith(contents: Record<string, string>, { refuses }: { refuses?: (path: string) => boolean } = {}) {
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
      read, cachedRead: read, 
      create: async (path: string, text: string) => {
        if (refuses?.(path)) throw new SecurityError('Refused by a rule');
        if (entries.has(path)) throw new Error('File already exists.');
        return add(path, text);
      },
      modify: async (file: TFile, text: string) => { contents[file.path] = text; },
      createFolder: async (path: string) => folder(path),
    },
    fileManager: { renameFile: async () => undefined },
    metadataCache: { getFileCache: () => ({}), resolvedLinks: {} },
  } as unknown as App;
  const router = new SemanticRouter(new ObsidianAPI(app), app);
  const route = (action: string, params: Record<string, unknown>) => router.route({ operation: 'vault', action, params });
  const render = async (action: string, params: Record<string, unknown>) => {
    const response = await route(action, params);
    expect(response.error).toBeUndefined();
    const text = formatResponse('vault', action, response.result);
    expect(text).not.toMatch(/Formatter error|undefined/);
    return text;
  };
  return Object.assign(render, { error: async (action: string, params: Record<string, unknown>) => (await route(action, params)).error?.message });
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
    expect(text).toContain('Partly copied.');
    expect(text).toContain('Not copied (1)\n- work/b.md');
  });

  it('copy of a folder does not claim success when nothing was copied', async () => {
    const text = await vaultWith({ 'work/b.md': 'UNREADABLE' })('copy', { path: 'work', destination: 'archive' });
    expect(text).toContain('✗ Copy: work');
    expect(text).toContain('Nothing was copied.');
    expect(text).toContain('Not copied (1)\n- work/b.md');
    expect(text).not.toContain('Success');
  });

  it('copy of a folder says why it was refused', async () => {
    const vault = vaultWith({ 'work/a.md': 'a' }, { refuses: () => true });
    expect(await vault.error('copy', { path: 'work', destination: 'archive' })).toBe('Refused by a rule');
  });

  it('copy of a folder goes on after a refused file, also when that file comes first', async () => {
    const vault = vaultWith({ 'work/a.md': 'a', 'work/b.md': 'b' }, { refuses: (path) => path === 'archive/a.md' });
    const text = await vault('copy', { path: 'work', destination: 'archive' });
    expect(text).toMatch(/Files copied\W+1/);
    expect(text).toContain('Not copied (1)\n- work/a.md');
  });

  it.each(['work/z', './work/z/', 'work//backup'])('refuses to copy a folder into itself as %s', async (destination) => {
    const vault = vaultWith({ 'work/a.md': 'a' });
    expect(await vault.error('copy', { path: 'work', destination, overwrite: true })).toContain('into itself');
    expect(await vault('copy', { path: 'work', destination: 'work-2' })).toContain('Successfully copied.');
  });

  it('a copy that stops at an existing file says what it already copied', async () => {
    const vault = vaultWith({ 'work/a.md': 'a', 'work/b.md': 'b', 'archive/b.md': 'old' });
    expect(await vault.error('copy', { path: 'work', destination: 'archive' }))
      .toBe('Destination already exists: archive/b.md. Set overwrite=true to replace. Copied before stopping: 1 file(s).');
  });

  it.each([['a file', 'work/a.md', 'archive/a.md'], ['a folder', 'work', 'archive']])(
    'copy of %s replaces only with overwrite, and overwrite also works for a new place', async (_what, path, destination) => {
      const contents: Record<string, string> = { 'work/a.md': 'new', 'archive/a.md': 'old' };
      const vault = vaultWith(contents);
      expect(await vault.error('copy', { path, destination })).toContain('Destination already exists: archive/a.md');
      expect(contents['archive/a.md']).toBe('old');
      await vault('copy', { path, destination, overwrite: true });
      expect(contents['archive/a.md']).toBe('new');
      expect(await vault('copy', { path, destination: destination.replace('archive', 'other'), overwrite: true })).toContain('Successfully copied.');
      expect(contents['other/a.md']).toBe('new');
    });

  it('a large folder is copied whole, and what was left out is still shown', async () => {
    const notes = Array.from({ length: 2400 }, (_, i) => [`work/note-with-a-long-name-${i}.md`, 'a']);
    const vault = vaultWith({ ...Object.fromEntries(notes) as Record<string, string>, 'work/zz.md': 'UNREADABLE' });
    const text = await vault('copy', { path: 'work', destination: 'archive' });
    expect(text).toMatch(/Files copied\W+2400/);
    expect(text).toContain('Not copied (1)\n- work/zz.md');
  });

  it('a split into many files keeps its total', async () => {
    const vault = vaultWith({ 'long.md': Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n') });
    const text = await vault('split', { path: 'long.md', splitBy: 'lines', linesPerFile: 1 });
    expect(text).toContain('3000 files');
    expect(text).toContain('... and 2980 more');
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
