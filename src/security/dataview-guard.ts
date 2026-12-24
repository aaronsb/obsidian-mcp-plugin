import { Debug } from '../utils/debug';
import { withOverrides } from './readable-app';

/**
 * Keeps notes the user has excluded, and files outside the vault, out of Dataview.
 *
 * A Dataview query can reach any note: as a source row, through a link
 * (`[[note]].field`), or in `file.inlinks`. Checking the paths in a result is
 * therefore not enough. All of those lookups go through the API's `index`, so
 * the query runs on a copy of the API whose index does not contain the excluded
 * notes. Links that a visible note has to an excluded one are cut down to the
 * name, because Dataview expands them to the full path.
 *
 * `csv()` takes a path from the query and also accepts files outside the vault
 * and web addresses. It is limited to files in the vault, with or without
 * exclusions.
 *
 * `FROM "some/path"` makes Dataview look that path up in the vault, where a
 * `file:` path reaches the disk and the answer shows whether the file exists.
 * The lookups are limited in the same way.
 *
 * `index` is internal to Dataview. When it does not look as expected, or trial
 * queries do not behave, access is refused if any exclusion is in force.
 *
 * References:
 * - Dataview 0.5.68: src/api/plugin-api.ts, src/query/engine.ts,
 *   src/data-index/resolver.ts, src/data-index/index.ts (CsvCache, PrefixIndex).
 */

interface Page {
  serialize(...args: unknown[]): unknown;
}

interface DataviewIndex {
  pages: Map<string, Page>;
  links: { getInverse(path: string): ReadonlySet<string> };
  csv: { get(path: string): Promise<unknown> };
  prefix: {
    get(path: string, filter?: (path: string) => boolean): Set<string>;
    pathExists(path: string): boolean;
    nodeExists(path: string): boolean;
  };
  metadataCache: {
    resolvedLinks: Record<string, Record<string, number>>;
    getFirstLinkpathDest(link: string, source: string): { path: string } | null;
  };
}

interface GuardableApi {
  index: DataviewIndex;
  query(dql: string): Promise<{ successful?: boolean; value?: { values?: unknown[] } }>;
}

export interface DataviewRules {
  hasPathRules: boolean;
  canRead: (path: string) => boolean;
  /** True only for the exact path of a file in the vault that agents may read. */
  isReadableFile: (path: string) => boolean;
}

const REFUSAL = 'Dataview is not available while path exclusions are on, because this version of Dataview '
  + 'cannot be kept to the notes you allow. Use the vault or bases tools instead.';

function hasExpectedShape(api: unknown): api is GuardableApi {
  const index = (api as Partial<GuardableApi> | null)?.index;
  return index?.pages instanceof Map
    && typeof index.links?.getInverse === 'function'
    && typeof index.csv?.get === 'function'
    && typeof index.prefix?.get === 'function'
    && typeof index.prefix.pathExists === 'function'
    && typeof index.prefix.nodeExists === 'function'
    && typeof index.metadataCache?.resolvedLinks === 'object'
    && typeof index.metadataCache.getFirstLinkpathDest === 'function';
}

/** Dataview's Link class, recognised by what it can do because its name is minified. */
function isLink(value: object): value is { path: string; withPath(path: string): unknown } {
  const link = value as { path?: unknown; withPath?: unknown };
  return typeof link.path === 'string' && typeof link.withPath === 'function';
}

/**
 * A copy of page data in which links to unreadable notes carry only the note's name.
 *
 * Dataview puts the same nested list items under both `children` and `subtasks`.
 * `copies` keeps them shared in the copy; without it the work doubles at every
 * list level.
 */
function trimLinks(value: unknown, canRead: (path: string) => boolean, copies = new Map<object, unknown>()): unknown {
  if (!value || typeof value !== 'object') return value;
  if (copies.has(value)) return copies.get(value);
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    copies.set(value, copy);
    for (const item of value) copy.push(trimLinks(item, canRead, copies));
    return copy;
  }
  if (isLink(value)) {
    const link = canRead(value.path) ? value : value.withPath(value.path.replace(/^.*\//, '').replace(/\.md$/, ''));
    copies.set(value, link);
    return link;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  // Defined rather than assigned, so that a field named __proto__ stays a field.
  const copy: object = {};
  copies.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(copy, key, {
      value: trimLinks(item, canRead, copies), configurable: true, enumerable: true, writable: true,
    });
  }
  return copy;
}

/** APIs on which the trial queries behaved. Keyed by the original API. */
const verified = new WeakSet<object>();

async function runTrials(guarded: GuardableApi, excluded: string, readable: string | undefined): Promise<boolean> {
  const rows = async (condition: string): Promise<number> => {
    const { successful, value } = await guarded.query(`LIST WHERE ${condition}`);
    return successful === true && Array.isArray(value?.values) ? value.values.length : NaN;
  };
  const is = (path: string) => `file.path = ${JSON.stringify(path)}`;
  if (await rows(is(excluded)) !== 0) return false;
  if (readable === undefined) return true;
  // A readable note must be found, or finding no excluded one proves nothing.
  return await rows(is(readable)) === 1
    && await rows(`${is(readable)} AND link(${JSON.stringify(excluded)}).file.path`) === 0;
}

/**
 * The Dataview API, limited to what the rules allow.
 * @throws when the limit cannot be guaranteed.
 */
export async function guardDataviewApi(api: unknown, rules: DataviewRules): Promise<unknown> {
  const { hasPathRules, canRead, isReadableFile } = rules;
  if (!hasExpectedShape(api)) {
    if (hasPathRules) throw new Error(REFUSAL);
    return withoutFiles(api as UnknownApi);
  }

  const { index } = api;
  const { links, csv, prefix, metadataCache } = index;
  // An excluded folder can hold notes that a later `!` rule opens up again. This
  // is judged from Dataview's own list, so the vault is not asked.
  const holdsReadable = (folder: string) =>
    [...index.pages.keys()].some((path) => path.startsWith(`${folder}/`) && canRead(path));
  // The vault's own root is always there. What a folder holds is filtered through `pages`.
  const canLookUp = (path: string) => path === '' || path === '/' || canRead(path) || holdsReadable(path);
  const fileOverrides = {
    prefix: withOverrides(prefix, {
      get: (path: string, filter?: (path: string) => boolean) => canLookUp(path) ? prefix.get(path, filter) : new Set(),
      pathExists: (path: string) => canLookUp(path) && prefix.pathExists(path),
      nodeExists: (path: string) => canLookUp(path) && prefix.nodeExists(path),
    }),
    csv: withOverrides(csv, {
      get: async (path: string) => {
        if (!isReadableFile(path)) throw new Error('csv() can only read a CSV file in the vault, by its full vault path');
        return csv.get(path);
      },
    }),
  };
  if (!hasPathRules) return withOverrides(api, { index: withOverrides(index, fileOverrides) });

  const pages = [...index.pages].filter(([path]) => canRead(path)).map(([path, page]) => [path, withOverrides(page, {
    serialize: (...args: unknown[]) => trimLinks(page.serialize(...args), canRead),
  })] as const);

  const guarded = withOverrides(api, {
    index: withOverrides(index, {
      ...fileOverrides,
      pages: new Map(pages),
      links: withOverrides(links, {
        getInverse: (path: string) => new Set([...links.getInverse(path)].filter(canRead)),
      }),
      metadataCache: withOverrides(metadataCache, {
        // Behind FROM [[note]] and FROM outgoing([[note]]).
        resolvedLinks: Object.fromEntries(
          Object.entries(metadataCache.resolvedLinks).filter(([path]) => canRead(path)),
        ),
        // Turns a bare name into a full path, which would show where a note is.
        getFirstLinkpathDest: (link: string, source: string) => {
          const file = metadataCache.getFirstLinkpathDest(link, source);
          return file && canRead(file.path) ? file : null;
        },
      }),
    }),
  });

  const excluded = [...index.pages.keys()].find((path) => !canRead(path));
  if (excluded !== undefined && !verified.has(api)) {
    if (!await runTrials(guarded, excluded, pages[0]?.[0])) {
      Debug.error('Dataview guard: the trial queries were not limited to allowed notes; refusing access.');
      throw new Error(REFUSAL);
    }
    verified.add(api);
  }
  return guarded;
}

type UnknownApi = Pick<GuardableApi, 'query'> & { pages?(source?: string): unknown };

/** For an API of unknown structure: refuse text that names a CSV file or a `file:` path, since those cannot be limited. */
function withoutFiles(api: UnknownApi): UnknownApi {
  const check = (text = '') => {
    // Dataview also reads a CSV file for FROM "some/file.csv".
    if (/\bcsv\s*\(|\.csv\b/i.test(text)) throw new Error('CSV files are not available with this version of Dataview');
    if (/"\s*file:/i.test(text)) throw new Error('Paths that start with file: are not allowed');
  };
  return withOverrides(api, {
    query: async (dql: string) => { check(dql); return api.query(dql); },
    ...(api.pages && { pages: (source?: string) => { check(source); return api.pages?.(source); } }),
  });
}
