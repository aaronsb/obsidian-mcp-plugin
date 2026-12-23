/**
 * Bases operations -> readable output (#391).
 *
 * Only the vault is faked. The router, the bases operation and BasesAPI are the
 * shipped ones, and their result goes into formatResponse untouched, so a
 * formatter that expects a shape the operation does not return fails here.
 */
import { App, TFile } from 'obsidian';
import { formatResponse } from '../../src/formatters';
import { SemanticRouter } from '../../src/semantic/router';
import { ObsidianAPI } from '../../src/utils/obsidian-api';

type Frontmatter = Record<string, unknown>;

const CTIME = Date.UTC(2026, 0, 1);

const WORK_BASE = `
filters:
  and:
    - 'status != "done"'
    - or:
        - 'file.hasTag("project")'
        - not:
            - 'archived == true'
formulas:
  label: 'status + "!"'
properties:
  status:
    displayName: State
views:
  - type: table
    name: Open work
    order:
      - file.name
      - note.status
      - status
      - formula.label
      - file.ctime
  - type: cards
    name: Gallery
    limit: 1
    filters: 'owner == "Mia"'
  - type: table
    name: Nothing
    filters: 'status == "no such status"'
`;

const NOTES: Record<string, Frontmatter> = {
  'projects/roof.md': { status: 'active', owner: 'Mia', tags: ['house', 'summer'] },
  'projects/shed.md': { status: 'waiting | parts', owner: 'Mia' },
  'projects/gate.md': { status: 'done', owner: 'Noah' }
};

function makeFile(path: string): TFile {
  const name = path.split('/').pop()!;
  const dot = name.lastIndexOf('.');
  return Object.assign(Object.create(TFile.prototype) as TFile, {
    path,
    name,
    basename: name.slice(0, dot),
    extension: name.slice(dot + 1),
    parent: { path: path.split('/').slice(0, -1).join('/') },
    stat: { size: 10, ctime: CTIME, mtime: CTIME }
  });
}

function makeRouter(bases: Record<string, string>, notes: Record<string, Frontmatter> = NOTES): SemanticRouter {
  const contents = new Map(Object.entries(bases));
  const files = [...Object.keys(bases), ...Object.keys(notes)].map(makeFile);
  const app = {
    vault: {
      getFiles: () => files,
      getMarkdownFiles: () => files.filter(f => f.extension === 'md'),
      getAbstractFileByPath: (path: string) => files.find(f => f.path === path) ?? null,
      read: async (file: TFile) => contents.get(file.path) ?? '',
      create: async (path: string, content: string) => {
        contents.set(path, content);
        files.push(makeFile(path));
      }
    },
    metadataCache: {
      getFileCache: (file: TFile) => ({ frontmatter: notes[file.path] }),
      trigger: () => undefined
    }
  } as unknown as App;
  return new SemanticRouter(new ObsidianAPI(app), app);
}

async function render(router: SemanticRouter, action: string, params: Record<string, unknown> = {}): Promise<string> {
  const response = await router.route({ operation: 'bases', action, params });
  expect(response.error).toBeUndefined();
  const text = formatResponse('bases', action, response.result);
  expect(text).not.toContain('Formatter error');
  return text;
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;

const path = 'areas/work.base';

describe('readable output of the bases operations', () => {
  let router: SemanticRouter;
  beforeEach(() => {
    router = makeRouter({ [path]: WORK_BASE });
  });

  describe('list', () => {
    it('shows each base with its full path and view names', async () => {
      const text = await render(router, 'list');
      expect(text).toContain('Found 1 base file\n');
      expect(text).toContain('1. areas/work.base\n   Views: Open work, Gallery, Nothing');
    });

    it('says so when the vault has no bases', async () => {
      expect(await render(makeRouter({}), 'list')).toContain('No .base files found in vault.');
    });
  });

  describe('read', () => {
    it('shows filters, formulas, properties and each view', async () => {
      const text = await render(router, 'read', { path });
      expect(text).toContain('Filters: status != "done" AND (file.hasTag("project") OR NOT (archived == true))');
      expect(text).toContain('label: status + "!"');
      expect(text).toContain('State');
      expect(text).toContain('1. Open work (table)\n   order: file.name, note.status, status, formula.label, file.ctime');
      expect(text).toContain('2. Gallery (cards)\n   limit: 1\n   filters: owner == "Mia"');
    });

    it('keeps settings the formatter has no special handling for', async () => {
      const text = await render(
        makeRouter({ [path]: 'views:\n  - type: table\n    name: A\n    sort:\n      - property: due\n        direction: DESC\nsummaries:\n  total: sum' }),
        'read',
        { path }
      );
      expect(text).toContain('sort: [{"property":"due","direction":"DESC"}]');
      expect(text).toContain('summaries: {"total":"sum"}');
    });

    it('copes with an empty base file', async () => {
      expect(await render(makeRouter({ [path]: '' }), 'read', { path })).toContain('No views defined.');
    });
  });

  describe('query', () => {
    it("shows the view's order columns, once each, with the full note path", async () => {
      const text = await render(router, 'query', { path });
      expect(text).toContain('Open work (table)');
      expect(text).toContain('Results: 2');
      expect(text).toContain('| path | status | formula.label | file.ctime |');
      expect(text).toContain('| projects/roof.md | active | active! | 2026-01-01T00:00Z |');
      expect(text).toContain('waiting \\| parts');
      expect(text).not.toContain('gate.md');
      expect(text).not.toContain('Mia');
      expect(count(text, 'roof')).toBe(1);
    });

    it('shows formulas and frontmatter once when the view names no columns', async () => {
      const text = await render(router, 'view', { path, viewName: 'Gallery' });
      expect(text).toContain('Gallery (cards)');
      expect(text).toContain('| path | formula.label | status | owner | tags |');
      expect(text).toContain('| projects/roof.md | active! | active | Mia | house, summer |');
      expect(count(text, 'Mia')).toBe(1);
    });

    it('says when the view limit may be hiding matches', async () => {
      const text = await render(router, 'view', { path, viewName: 'Gallery' });
      expect(text).toContain('Results: 1 (view limit is 1, more notes may match)');
    });

    it('says so when nothing matches', async () => {
      const text = await render(router, 'view', { path, viewName: 'Nothing' });
      expect(text).toContain('Results: 0');
      expect(text).toContain('No matching notes.');
    });

    it('caps the default columns and names the ones it leaves out', async () => {
      const wide = Object.fromEntries('abcdefgh'.split('').map(k => [`prop_${k}`, k]));
      const text = await render(
        makeRouter({ [path]: 'views:\n  - type: table\n    name: All' }, { 'n.md': wide }),
        'query',
        { path }
      );
      expect(text).toContain('| path | prop_a | prop_b | prop_c | prop_d | prop_e | prop_f |');
      expect(text).toContain('Not shown: prop_g, prop_h');
    });

    it('caps a long result but keeps the true total and the order columns', async () => {
      // Large enough that the router would trim the structured payload.
      const many = Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => [
          `log/${String(i).padStart(3, '0')}.md`,
          { status: 'open', body: 'x'.repeat(500) }
        ])
      );
      const text = await render(makeRouter({ [path]: WORK_BASE }, many), 'query', { path });
      expect(text).toContain('Results: 300');
      expect(text).toContain('| path | status | formula.label | file.ctime |');
      expect(count(text, '| log/')).toBe(20);
      expect(text).toContain('... and 280 more');
      expect(text.length).toBeLessThan(5000);
    });
  });

  it('create reports the new path and the result reads back', async () => {
    const config = { views: [{ type: 'table', name: 'Fresh' }] };
    expect(await render(router, 'create', { path: 'new.base', config })).toContain('Path: new.base');
    expect(await render(router, 'read', { path: 'new.base' })).toContain('1. Fresh (table)');
  });

  it.each(['csv', 'json', 'markdown'])('export shows the %s data', async (format) => {
    const text = await render(router, 'export', { path, format });
    expect(text).toContain(`Format: ${format.toUpperCase()}`);
    expect(text).toContain('roof');
  });

  it('raw mode returns the operation result as is, still trimmed to the size limit', async () => {
    const small = await router.route({ operation: 'bases', action: 'query', params: { path, raw: true } });
    const parsed = JSON.parse(formatResponse('bases', 'query', small.result, true)) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(['notes', 'total', 'view']);

    const many = Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => [`${i}.md`, { status: 'open', body: 'x'.repeat(500) }])
    );
    const large = await makeRouter({ [path]: WORK_BASE }, many)
      .route({ operation: 'bases', action: 'query', params: { path, raw: true } });
    expect(large.result).toHaveProperty('_truncated', true);
  });
});
