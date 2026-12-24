import { App, TFile } from 'obsidian';
import { GraphSearchParams, GraphSearchTool } from '../src/tools/graph-search';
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

const TAGS: Record<string, string[]> = {
  'work/hub.md': ['#project'],
  'work/plan.md': ['#project/alpha'],
  'work/notes.md': [],
  'workshop/plan.md': ['#project']
};

function traverse(filters: Partial<GraphSearchParams>): string[] {
  const files = Object.keys(TAGS).map(makeFile);
  const app = {
    vault: {
      getFiles: () => files,
      getAbstractFileByPath: (path: string) => files.find((f) => f.path === path) ?? null
    },
    metadataCache: {
      resolvedLinks: { 'work/hub.md': { 'work/plan.md': 1, 'work/notes.md': 1, 'workshop/plan.md': 1 } },
      getFileCache: (file: TFile) => ({ tags: TAGS[file.path].map((tag) => ({ tag })) })
    }
  } as unknown as App;
  const tool = new GraphSearchTool({ getIgnoreManager: () => undefined } as unknown as ObsidianAPI, app);
  const { nodes } = tool.search({ operation: 'traverse', sourcePath: 'work/hub.md', ...filters });
  return nodes!.map((node) => node.path);
}

describe('graph.traverse filters', () => {
  it.each([
    ['a folder', { folderFilter: 'work' }, ['work/hub.md', 'work/plan.md', 'work/notes.md']],
    ['a folder with slashes', { folderFilter: '/work/' }, ['work/hub.md', 'work/plan.md', 'work/notes.md']],
    ['the whole vault', { folderFilter: '/' }, Object.keys(TAGS)],
    ['a tag', { tagFilter: ['project'] }, ['work/hub.md', 'work/plan.md', 'workshop/plan.md']],
    ['a folder and a name', { folderFilter: 'work', fileFilter: 'hub|plan' }, ['work/hub.md', 'work/plan.md']],
    ['no tags', { tagFilter: [] }, Object.keys(TAGS)]
  ])('%s', (_name, filters, expected) => {
    expect(traverse(filters)).toEqual(expected);
  });
});
