import { App, TFile } from 'obsidian';
import { ObsidianAPI } from '../src/utils/obsidian-api';

function makeApp(notes: Record<string, string>): App {
  const files = Object.keys(notes).map((path) => {
    const name = path.split('/').pop()!;
    return Object.assign(Object.create(TFile.prototype), {
      path,
      name,
      basename: name.replace(/\.md$/, ''),
      extension: 'md',
      stat: { size: 1, mtime: 0 }
    }) as TFile;
  });

  return {
    vault: {
      getFiles: () => files,
      getMarkdownFiles: () => files,
      read: async (file: TFile) => notes[file.path]
    },
    metadataCache: { getFileCache: () => null }
  } as unknown as App;
}

const app = makeApp({
  'both.md': 'These are the Edited Quokkas I took last week.',
  'one-word.md': 'I edited the draft, edited it again, and edited it once more.',
  'apart.md': 'The quokkas were edited later.',
  'edited quokkas.md': 'Only the title has the phrase.'
});

type Strategy = 'filename' | 'content' | 'combined';

async function search(query: string, options?: { ranked?: boolean }, strategy: Strategy = 'combined'): Promise<string[]> {
  const response = await new ObsidianAPI(app).searchPaginated(query, 1, 10, strategy, true, options);
  return response.results.map((r) => r.path).sort();
}

describe('search for a quoted phrase', () => {
  test.each([undefined, { ranked: true }, { ranked: false }])(
    'only returns notes that contain the phrase (options: %j)',
    async (options) => {
      expect(await search('"edited quokkas"', options)).toEqual(['both.md', 'edited quokkas.md']);
    }
  );

  test('snippet shows the phrase', async () => {
    const response = await new ObsidianAPI(app).searchPaginated('"quokkas I took"');
    expect(response.results).toHaveLength(1);
    expect(response.results[0].snippet?.content).toContain('Quokkas I took');
  });

  test('unquoted words are still matched separately', async () => {
    expect(await search('edited quokkas')).toContain('one-word.md');
  });

  test('phrases can still be combined with OR', async () => {
    expect(await search('"edited quokkas" OR "once more"')).toEqual([
      'both.md',
      'edited quokkas.md',
      'one-word.md'
    ]);
  });
});

describe('search for quoted phrases with a strategy, an operator or other words', () => {
  const inStrategy = (query: string, strategy: Strategy) => search(query, undefined, strategy);

  test('the search strategy decides where a phrase may match', async () => {
    expect(await inStrategy('"edited quokkas"', 'filename')).toEqual(['edited quokkas.md']);
    expect(await inStrategy('"edited quokkas"', 'content')).toEqual(['both.md']);
  });

  test('the search strategy decides where AND and OR terms may match', async () => {
    expect(await inStrategy('"edited quokkas" AND edited', 'filename')).toEqual(['edited quokkas.md']);
    expect(await inStrategy('quokkas OR draft', 'content')).toEqual(['apart.md', 'both.md', 'one-word.md']);
  });

  test('every phrase is required', async () => {
    expect(await search('"edited quokkas" "last week"')).toEqual(['both.md']);
  });

  test('words outside the quotes only rank the matches', async () => {
    const ranked = async (query: string) =>
      (await new ObsidianAPI(app).searchPaginated(query)).results.map((r) => r.path);
    expect(await ranked('"edited quokkas" title phrase')).toEqual(['edited quokkas.md', 'both.md']);
    expect(await ranked('week "quokkas"')).toHaveLength(3);

    const api = new ObsidianAPI(makeApp({ 'a.md': 'red fox', 'b.md': 'red fox in the forest', 'c.md': 'forest' }));
    expect((await api.searchPaginated('"red fox" forest')).results.map((r) => r.path)).toEqual(['b.md', 'a.md']);
  });

  test('an operand that mixes a phrase and a word needs both', async () => {
    expect(await search('"edited quokkas" week AND took')).toEqual(['both.md']);
    expect(await search('"edited quokkas" week OR "once more"')).toEqual(['both.md', 'one-word.md']);
  });

  test('quotes after an operator are not searched for', async () => {
    expect(await search('content:"edited quokkas"')).toEqual(['both.md']);
    expect(await search('file:"edited quokkas"')).toEqual(['edited quokkas.md']);
    expect(await search('path:"edited quokkas"')).toEqual(['edited quokkas.md']);
  });

  test('an empty quoted operand matches nothing', async () => {
    expect(await search('"last week" OR ""')).toEqual(['both.md']);
  });

  test('AND inside quotes is part of the phrase', async () => {
    const api = new ObsidianAPI(makeApp({ 'a.md': 'salt AND pepper', 'b.md': 'salt, then pepper', 'c.md': 'oil' }));
    const paths = (await api.searchPaginated('"salt AND pepper" OR oil')).results.map((r) => r.path);
    expect(paths.sort()).toEqual(['a.md', 'c.md']);
  });

  test('quote marks that do not enclose a phrase leave ranked search alone', async () => {
    expect(await search('edited "quokkas')).toEqual(await search('edited quokkas'));
    expect(await search('5" edited 8" quokkas')).toEqual(await search('5 edited 8 quokkas'));
  });

  test('a phrase in both the name and the content still gets a snippet', async () => {
    const api = new ObsidianAPI(makeApp({ 'red fox.md': 'The red fox.' }));
    expect((await api.searchPaginated('"red fox"')).results[0].snippet?.content).toBe('The red fox.');
  });
});
