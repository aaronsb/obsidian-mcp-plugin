/**
 * Quoted phrases in vault.search (#392), through the search entry point.
 */
import { App, TFile } from 'obsidian';
import { ObsidianAPI } from '../src/utils/obsidian-api';

const NOTES: Record<string, string> = {
  'both.md': 'Last week.\nThese are the Edited Quokkas I took.',
  'both-with-habitat.md': 'The edited quokkas in their habitat.',
  'one-word.md': 'I edited the draft, then edited it again. Habitat, habitat.',
  'apart.md': 'The quokkas were edited later.',
  'Edited quokkas.md': 'Only the title has it.',
  'photo.png': ''
};

function makeApi(notes: Record<string, string> = NOTES): ObsidianAPI {
  const files = Object.keys(notes).map(path => {
    const name = path.split('/').pop()!;
    const dot = name.lastIndexOf('.');
    return Object.assign(Object.create(TFile.prototype) as TFile, {
      path,
      name,
      basename: name.slice(0, dot),
      extension: name.slice(dot + 1),
      stat: { size: 1, mtime: 0, ctime: 0 }
    });
  });
  return new ObsidianAPI({
    vault: { getFiles: () => files, read: async (file: TFile) => notes[file.path] },
    metadataCache: { getFileCache: () => null }
  } as unknown as App);
}

type Strategy = 'filename' | 'content' | 'combined';

async function ordered(query: string, strategy?: Strategy, options?: { ranked?: boolean }): Promise<string[]> {
  const response = await makeApi().searchPaginated(query, 1, 10, strategy, true, options);
  return response.results.map(r => r.path);
}
const found = async (...args: Parameters<typeof ordered>): Promise<string[]> => (await ordered(...args)).sort();

const WITH_PHRASE = ['Edited quokkas.md', 'both-with-habitat.md', 'both.md'];

describe('vault.search with a quoted phrase', () => {
  it.each([undefined, { ranked: true }, { ranked: false }])(
    'returns only notes containing the phrase, in any case (options: %j)',
    async options => {
      expect(await found('"edited quokkas"', undefined, options)).toEqual(WITH_PHRASE);
      expect(await found('  "EDITED Quokkas" ', undefined, options)).toEqual(WITH_PHRASE);
    }
  );

  it('looks where the search strategy says', async () => {
    expect(await found('"edited quokkas"', 'filename')).toEqual(['Edited quokkas.md']);
    expect(await found('"edited quokkas"', 'content')).toEqual(['both-with-habitat.md', 'both.md']);
  });

  it('puts a snippet of the phrase on the result', async () => {
    const response = await makeApi().searchPaginated('"quokkas I took"');
    expect(response.results).toHaveLength(1);
    expect(response.results[0].snippet).toMatchObject({
      content: 'These are the Edited Quokkas I took.',
      lineStart: 2
    });
  });

  it('matches phrases the ranked tokenizer cannot see', async () => {
    const api = makeApi({ 'a.md': 'It is what it is.', 'b.md': 'это просто пример', 'c.md': 'nothing' });
    expect((await api.searchPaginated('"it is what it is"')).results.map(r => r.path)).toEqual(['a.md']);
    expect((await api.searchPaginated('"просто пример"')).results.map(r => r.path)).toEqual(['b.md']);
  });

  it('finds a quoted file name including its extension', async () => {
    expect(await found('"photo.png"')).toEqual(['photo.png']);
  });

  it('treats AND, OR and operators inside quotes as text', async () => {
    const api = makeApi({ 'a.md': 'salt AND pepper', 'b.md': 'salt, then pepper', 'c.md': 'see tag:x here' });
    expect((await api.searchPaginated('"salt AND pepper"')).results.map(r => r.path)).toEqual(['a.md']);
    expect((await api.searchPaginated('"tag:x here"')).results.map(r => r.path)).toEqual(['c.md']);
  });

  it('honours quotes after an operator', async () => {
    expect(await found('content:"edited quokkas"')).toEqual(['both-with-habitat.md', 'both.md']);
    expect(await found('file:"edited quokkas"')).toEqual(['Edited quokkas.md']);
  });
});

describe('vault.search with a quoted phrase and other words', () => {
  it('requires the phrase and uses the other words only to rank', async () => {
    const paths = await ordered('"edited quokkas" habitat');
    expect(paths[0]).toBe('both-with-habitat.md');
    expect(paths.sort()).toEqual(WITH_PHRASE);
    expect(await found('habitat "edited quokkas"')).toEqual(WITH_PHRASE);
  });

  it('requires every phrase when there are several', async () => {
    expect(await found('"edited quokkas" "their habitat"')).toEqual(['both-with-habitat.md']);
  });

  it('leaves quote marks that do not enclose a phrase to ranked search', async () => {
    expect(await found('edited "quokkas')).toEqual(await found('edited quokkas'));
    expect(await found('5" edited 8" quokkas')).toEqual(await found('5 edited 8 quokkas'));
    expect(await found('""')).toEqual([]);
  });
});

describe('vault.search with quoted AND/OR operands', () => {
  it('matches a quoted operand as a phrase', async () => {
    expect(await found('"edited quokkas" AND habitat')).toEqual(['both-with-habitat.md']);
    expect(await found('"quokkas were" OR "edited it again"')).toEqual(['apart.md', 'one-word.md']);
  });

  it('requires every part of an operand that mixes a phrase and other text', async () => {
    expect(await found('"edited quokkas" habitat AND their')).toEqual(['both-with-habitat.md']);
    expect(await found('"edited quokkas" habitat OR "were edited"')).toEqual(['apart.md', 'both-with-habitat.md']);
  });

  it('looks where the search strategy says', async () => {
    expect(await found('"edited quokkas" AND edited', 'filename')).toEqual(['Edited quokkas.md']);
    expect(await found('"edited quokkas" OR nowhere', 'content')).toEqual(['both-with-habitat.md', 'both.md']);
  });

  it('does not let an empty quoted operand match everything', async () => {
    expect(await found('"their habitat" OR ""')).toEqual(['both-with-habitat.md']);
  });
});

describe('unquoted vault.search', () => {
  it('still ranks notes that contain any of the words', async () => {
    expect(await found('edited quokkas')).toEqual(
      ['Edited quokkas.md', 'apart.md', 'both-with-habitat.md', 'both.md', 'one-word.md']
    );
  });

  it('still combines unquoted operands', async () => {
    expect(await found('edited AND habitat')).toEqual(['both-with-habitat.md', 'one-word.md']);
    expect(await found('took OR later')).toEqual(['apart.md', 'both.md']);
  });
});
