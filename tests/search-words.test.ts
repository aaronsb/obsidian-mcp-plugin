import { App, TFile } from 'obsidian';
import { ObsidianAPI } from '../src/utils/obsidian-api';

function makeFile(path: string): TFile {
  const name = path.split('/').pop()!;
  return Object.assign(Object.create(TFile.prototype), {
    path,
    name,
    basename: name.replace(/\.md$/, ''),
    extension: 'md',
    stat: { size: 1, mtime: 0, ctime: 0 }
  }) as TFile;
}

function apiFor(notes: Record<string, string>): ObsidianAPI {
  const files = Object.keys(notes).map(makeFile);
  return new ObsidianAPI({
    vault: {
      getFiles: () => files,
      getMarkdownFiles: () => files,
      read: async (file: TFile) => notes[file.path]
    },
    metadataCache: { getFileCache: () => null }
  } as unknown as App);
}

const api = apiFor({
  'german.md': 'Die Größe der Küche ist wichtig.',
  'russian.md': 'Следующая встреча в пятницу.',
  'hindi.md': 'यह हिन्दी का नोट है।',
  'short.md': 'We talked about AI and the to do list.',
  'plain.md': 'Nothing special, only a gr e pair.'
});

async function search(query: string): Promise<string[]> {
  return (await api.searchPaginated(query)).results.map((r) => r.path).sort();
}

describe('search for single words', () => {
  it.each([
    ['größe', ['german.md']],
    ['KÜCHE', ['german.md']],
    ['встреча', ['russian.md']],
    ['हिन्दी', ['hindi.md']],
    ['AI', ['short.md']],
    ['to do', ['short.md']]
  ])('%s', async (query, expected) => {
    expect(await search(query)).toEqual(expected);
  });

  it('still ignores short and common words next to longer ones', async () => {
    expect(await search('the AI kitchen meeting')).toEqual([]);
    expect(await search('the special')).toEqual(['plain.md']);
  });
});
