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

async function search(query: string, options?: { ranked?: boolean }): Promise<string[]> {
  const response = await new ObsidianAPI(app).searchPaginated(query, 1, 10, 'combined', true, options);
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
