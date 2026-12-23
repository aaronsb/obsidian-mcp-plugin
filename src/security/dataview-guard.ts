import { Debug } from '../utils/debug';
import { withOverrides } from './readable-app';

/**
 * Keeps notes the user has excluded out of Dataview results.
 *
 * A Dataview query can reach any note: as a source row, through a link
 * (`[[note]].field`), or in `file.inlinks`. Checking the paths in a result is
 * therefore not enough. All of those lookups go through the API's `index`, so
 * the query runs on a copy of the API whose index does not contain the excluded
 * notes.
 *
 * `index` is internal to Dataview. When it does not look as expected, or a trial
 * query still finds an excluded note, access is refused.
 *
 * References:
 * - Dataview 0.5.68: src/api/plugin-api.ts, src/query/engine.ts,
 *   src/data-index/resolver.ts.
 */

type Paths = ReadonlySet<string>;

interface DataviewIndex {
  pages: Map<string, unknown>;
  links: { getInverse(path: string): Paths };
  csv: { get(path: string): Promise<unknown> };
  metadataCache: { resolvedLinks: Record<string, Record<string, number>> };
}

interface GuardableApi {
  index: DataviewIndex;
  query(dql: string): Promise<{ successful?: boolean; value?: { values?: unknown[] } }>;
}

const REFUSAL = 'Dataview is not available while path exclusions are on, because this version of Dataview '
  + 'cannot be kept to the notes you allow. Use the vault or bases tools instead.';

function hasExpectedShape(api: unknown): api is GuardableApi {
  const index = (api as Partial<GuardableApi> | null)?.index;
  return index?.pages instanceof Map
    && typeof index.links?.getInverse === 'function'
    && typeof index.csv?.get === 'function'
    && typeof index.metadataCache?.resolvedLinks === 'object';
}

/** APIs on which the trial query found nothing it should not. Keyed by the original API. */
const verified = new WeakSet<object>();

/**
 * The Dataview API, limited to notes for which `canRead` is true.
 * @throws when the limit cannot be guaranteed.
 */
export async function guardDataviewApi(api: unknown, canRead: (path: string) => boolean): Promise<unknown> {
  if (!hasExpectedShape(api)) throw new Error(REFUSAL);
  const { index } = api;
  const { links, csv, metadataCache } = index;

  const guarded = withOverrides(api, {
    index: withOverrides(index, {
      pages: new Map([...index.pages].filter(([path]) => canRead(path))),
      links: withOverrides(links, {
        getInverse: (path: string) => new Set([...links.getInverse(path)].filter(canRead)),
      }),
      csv: withOverrides(csv, {
        get: async (path: string) => {
          if (!canRead(path)) throw new Error(`Access to path '${path}' is blocked`);
          return csv.get(path);
        },
      }),
      // Behind FROM [[note]] and FROM outgoing([[note]]).
      metadataCache: withOverrides(metadataCache, {
        resolvedLinks: Object.fromEntries(
          Object.entries(metadataCache.resolvedLinks).filter(([path]) => canRead(path)),
        ),
      }),
    }),
  });

  const excluded = [...index.pages.keys()].find((path) => !canRead(path));
  if (excluded !== undefined && !verified.has(api)) {
    const trial = await guarded.query(`LIST WHERE file.path = ${JSON.stringify(excluded)}`);
    if (trial.successful !== true || !Array.isArray(trial.value?.values) || trial.value.values.length > 0) {
      Debug.error('Dataview guard: the trial query was not limited to allowed notes; refusing access.');
      throw new Error(REFUSAL);
    }
    verified.add(api);
  }
  return guarded;
}
