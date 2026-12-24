import { App, TFile } from 'obsidian';
import { ObsidianAPI, PatchParams } from '../src/utils/obsidian-api';

async function patch(content: string, params: PatchParams): Promise<string> {
  const file = Object.assign(Object.create(TFile.prototype), { path: 'note.md', extension: 'md' }) as TFile;
  let written = content;
  const api = new ObsidianAPI({
    vault: {
      getAbstractFileByPath: () => file,
      read: async () => content,
      modify: async (_file: TFile, text: string) => { written = text; }
    }
  } as unknown as App);
  await api.patchVaultFile('note.md', params);
  return written;
}

const NOTE = '---\ntitle: T\ntags:\n  - one\n  - two\nstatus: draft\n---\nBody';

function patchField(content: string, operation: string, text: string, target = 'tags'): Promise<string> {
  return patch(content, { targetType: 'frontmatter', target, operation, content: text });
}

describe('edit.patch on a frontmatter value of several lines', () => {
  it('replace removes the old lines', async () => {
    expect(await patchField(NOTE, 'replace', '[three]')).toBe('---\ntitle: T\ntags: [three]\nstatus: draft\n---\nBody');
  });

  it('append adds an item at the end of the list', async () => {
    expect(await patchField(NOTE, 'append', 'three')).toBe(NOTE.replace('  - two\n', '  - two\n  - three\n'));
  });

  it('prepend adds an item at the start of the list', async () => {
    expect(await patchField(NOTE, 'prepend', 'zero')).toBe(NOTE.replace('  - one\n', '  - zero\n  - one\n'));
  });

  it('takes several items, written as a list', async () => {
    expect(await patchField(NOTE, 'append', '- three\n- four')).toBe(
      NOTE.replace('  - two\n', '  - two\n  - three\n  - four\n')
    );
  });

  it('reads a list that is not indented and ends the frontmatter', async () => {
    const note = '---\ntags:\n- one\n---\nBody';
    expect(await patchField(note, 'append', 'two')).toBe('---\ntags:\n- one\n- two\n---\nBody');
    expect(await patchField(note, 'replace', 'two')).toBe('---\ntags: two\n---\nBody');
  });

  it('replaces a text block with a blank line in it', async () => {
    const note = '---\nsummary: |\n  first\n\n  last\nstatus: draft\n---\nBody';
    expect(await patchField(note, 'replace', 'short', 'summary')).toBe('---\nsummary: short\nstatus: draft\n---\nBody');
  });

  it('refuses to append to other values of several lines', async () => {
    const note = '---\nauthor:\n  name: Mia\n---\nBody';
    await expect(patchField(note, 'append', 'x', 'author')).rejects.toThrow("operation='replace'");
  });
});
