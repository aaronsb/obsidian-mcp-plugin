/**
 * Bases operations -> formatters. Only the vault is stubbed, so the formatters get
 * exactly what the operations return (#391).
 */
import { App, TFile } from 'obsidian';
import { formatResponse } from '../../src/formatters';
import { SemanticRouter } from '../../src/semantic/router';
import { ObsidianAPI } from '../../src/utils/obsidian-api';

const BASE = [
  'filters:',
  '  and:',
  "    - 'status == \"active\"'",
  'formulas:',
  "  label: 'status'",
  'views:',
  '  - type: table',
  '    name: Open work',
  '  - type: cards',
  '    name: Gallery'
].join('\n');

const NOTES: Record<string, Record<string, unknown>> = {
  'projects/roof.md': { status: 'active', owner: 'Mia', tags: ['house', 'summer'] },
  'projects/shed.md': { status: 'done', owner: 'Noah' }
};

function makeFile(path: string): TFile {
  const name = path.split('/').pop()!;
  const [basename, extension] = name.split('.');
  return Object.assign(Object.create(TFile.prototype), {
    path,
    name,
    basename,
    extension,
    stat: { size: 1, ctime: 0, mtime: 0 }
  }) as TFile;
}

function render(files: Record<string, string>) {
  const all = [...Object.keys(files), ...Object.keys(NOTES)].map(makeFile);
  const app = {
    vault: {
      getFiles: () => all,
      getMarkdownFiles: () => all.filter((f) => f.extension === 'md'),
      getAbstractFileByPath: (path: string) => all.find((f) => f.path === path) ?? null,
      read: async (file: TFile) => files[file.path] ?? ''
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: NOTES[file.path] }),
      trigger: () => undefined
    }
  } as unknown as App;
  const router = new SemanticRouter(new ObsidianAPI(app), app);

  return async (action: string, params: Record<string, unknown> = {}) => {
    const response = await router.route({ operation: 'bases', action, params });
    expect(response.error).toBeUndefined();
    return formatResponse('bases', action, response.result);
  };
}

describe('readable output of the bases operations', () => {
  const bases = render({ 'areas/work.base': BASE });

  it('list shows each base with its path and views', async () => {
    const text = await bases('list');
    expect(text).not.toContain('Formatter error');
    expect(text).toContain('Found 1 base file\n');
    expect(text).toContain('1. work\n   areas/work.base\n   Views: Open work, Gallery');
  });

  it('list says so when there are no bases', async () => {
    expect(await render({})('list')).toContain('No .base files found in vault.');
  });

  it('read shows the filters, formulas and views', async () => {
    const text = await bases('read', { path: 'areas/work.base' });
    expect(text).not.toContain('Formatter error');
    expect(text).toContain('{"and":["status == \\"active\\""]}');
    expect(text).toContain('label: status');
    expect(text).toContain('- Open work (table)');
    expect(text).toContain('- Gallery (cards)');
  });

  it('read copes with an empty base file', async () => {
    const text = await render({ 'empty.base': '' })('read', { path: 'empty.base' });
    expect(text).not.toContain('Formatter error');
  });

  it.each([
    ['query', 'Open work (table)', { path: 'areas/work.base' }],
    ['view', 'Gallery (cards)', { path: 'areas/work.base', viewName: 'Gallery' }]
  ])('%s shows the matching notes once', async (action, view, params) => {
    const text = await bases(action, params);
    expect(text).not.toContain('Formatter error');
    expect(text).toContain(`View: ${view}`);
    expect(text).toContain('Results: 1');
    expect(text).toContain('1. **roof**\n   path: projects/roof.md\n   status: active');
    expect(text).toContain('tags: ["house","summer"]');
    expect(text).not.toContain('shed');
    expect(text).not.toContain('file.');
    expect(text.match(/Mia/g)).toHaveLength(1);
  });

  it('query says so when nothing matches', async () => {
    const none = render({ 'none.base': BASE.replace('active', 'paused') });
    expect(await none('query', { path: 'none.base' })).toContain('No matching entries found.');
  });
});
