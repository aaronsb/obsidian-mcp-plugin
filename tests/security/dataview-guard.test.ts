/** The parts of the Dataview guard that the exclusion matrix cannot show. */
import { guardDataviewApi } from '../../src/security/dataview-guard';

type Item = { link: unknown; children: Item[]; subtasks: Item[] };
const link = (path: string): object => Object.assign(Object.create({ withPath: link }), { path });

/** An API with these notes, on which the trial queries behave. */
function apiWith(serialize: () => object, notes = ['open.md', 'private/a.md']) {
  type Prefix = { get(path: string): Set<string>; pathExists(path: string): boolean; nodeExists(path: string): boolean };
  type Index = { prefix: Prefix; pages: Map<string, { serialize(): object }>; metadataCache: { resolvedLinks: object } };
  return {
    index: {
      pages: new Map(notes.map((path) => [path, { serialize }] as const)),
      links: { getInverse: () => new Set<string>() }, csv: { get: async () => null },
      prefix: { get: () => new Set(['x.md']), pathExists: () => true, nodeExists: () => true },
      metadataCache: { resolvedLinks: { 'open.md': {}, 'private/a.md': {} }, getFirstLinkpathDest: () => null },
    } as Index,
    async query(dql: string) {
      const path = /file\.path = "(.+?)"/.exec(dql)?.[1] ?? '';
      return { successful: true, value: { values: this.index.pages.has(path) && !dql.includes(' AND ') ? [path] : [] } };
    },
    page(path: string) { return this.index.pages.get(path)?.serialize(); },
  };
}

describe('Dataview guard', () => {
  it('copies a shared nested list once, however deep it is', async () => {
    const depth = 40; // Copying each level twice would take 2^40 steps.
    let item: Item = { link: link('private/a.md'), children: [], subtasks: [] };
    for (let level = 1; level < depth; level++) {
      const below = [item];
      item = { link: link('private/a.md'), children: below, subtasks: below };
    }
    let checks = 0;
    const canRead = (path: string) => { checks++; return !path.startsWith('private/'); };
    const guarded = await guardDataviewApi(apiWith(() => ({ lists: [item] })), {
      hasPathRules: true, canRead, isReadableFile: () => false,
    }) as ReturnType<typeof apiWith>;

    checks = 0;
    let copy: Item | undefined = (guarded.page('open.md') as { lists: Item[] }).lists[0];
    expect(checks).toBe(depth);
    let levels = 0;
    for (; copy; copy = copy.children[0]) {
      levels++;
      expect(copy.link).toEqual({ path: 'a' });
      expect(copy.subtasks).toEqual(copy.children[0] ? [expect.anything()] : []);
      if (copy.children[0]) expect(copy.subtasks[0]).toBe(copy.children[0]);
    }
    expect(levels).toBe(depth);
    expect(item.link).toEqual({ path: 'private/a.md' }); // Dataview's own data is untouched.
  });

  it('leaves excluded notes out of the link table', async () => {
    const guarded = await guardDataviewApi(apiWith(() => ({})), {
      hasPathRules: true, canRead: (path) => !path.startsWith('private/'), isReadableFile: () => false,
    }) as ReturnType<typeof apiWith>;
    expect(guarded.index.metadataCache.resolvedLinks).toEqual({ 'open.md': {} });
  });

  it.each([true, false])('answers as if an unreadable path did not exist, with path rules: %s', async (hasPathRules) => {
    const { index: { prefix } } = await guardDataviewApi(apiWith(() => ({})), {
      hasPathRules, canRead: (path) => path !== '' && !/^(private\/|file:)/.test(path), isReadableFile: () => false,
    }) as ReturnType<typeof apiWith>;
    const answers = (path: string) => [prefix.get(path).size, prefix.pathExists(path), prefix.nodeExists(path)];
    for (const path of ['private/s.csv', 'private/a', 'file:/etc/x.csv', 'file://server/share/x']) {
      expect({ path, answers: answers(path) }).toEqual({ path, answers: [0, false, false] });
    }
    // LIST without a source asks for ''.
    for (const path of ['', '/', 'notes']) expect({ path, answers: answers(path) }).toEqual({ path, answers: [1, true, true] });
  });

  it('finds a folder that is excluded but holds a readable note', async () => {
    const { index: { prefix, pages } } = await guardDataviewApi(apiWith(() => ({}), ['open.md', 'private/a.md', 'private/shared.md', 'secret/b.md']), {
      hasPathRules: true, isReadableFile: () => false,
      canRead: (path) => path === 'private/shared.md' || !/^(private|secret)(\/|$)/.test(path),
    }) as ReturnType<typeof apiWith>;
    expect([prefix.nodeExists('private'), prefix.pathExists('private'), prefix.get('private').size]).toEqual([true, true, 1]);
    expect([prefix.nodeExists('secret'), prefix.pathExists('secret'), prefix.get('secret').size]).toEqual([false, false, 0]);
    expect([...pages.keys()]).toEqual(['open.md', 'private/shared.md']);
  });

  it('refuses file: paths on a Dataview version it does not know', async () => {
    const inner = { query: jest.fn(async () => 'rows'), pages: jest.fn(() => 'pages') };
    const guarded = await guardDataviewApi(inner, {
      hasPathRules: false, canRead: () => true, isReadableFile: () => true,
    }) as { query(dql: string): Promise<unknown>; pages(source?: string): unknown };
    await expect(guarded.query('LIST FROM "file://server/share/x"')).rejects.toThrow('file:');
    expect(() => guarded.pages('"FILE:/x"')).toThrow('file:');
    expect(inner.query).not.toHaveBeenCalled();
    expect(inner.pages).not.toHaveBeenCalled();
    expect([guarded.pages(), guarded.pages('"notes"')]).toEqual(['pages', 'pages']);
  });

  it.each([
    'TABLE c FROM csv("file:/x.csv")', 'TABLE c FROM CSV ("x")', 'LIST FROM "file:/x.csv"', 'LIST FROM "a/B.CSV" WHERE c',
  ])('refuses %s on a Dataview version it does not know', async (dql) => {
    const query = jest.fn(async () => 'rows');
    const guarded = await guardDataviewApi({ query }, {
      hasPathRules: false, canRead: () => true, isReadableFile: () => true,
    }) as { query(dql: string): Promise<unknown> };
    await expect(guarded.query(dql)).rejects.toThrow('CSV');
    expect(query).not.toHaveBeenCalled();
    await expect(guarded.query('LIST FROM "projects"')).resolves.toBe('rows');
  });
});
