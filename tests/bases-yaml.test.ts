/**
 * The YAML bridge must keep reading `.base` files and frontmatter the way
 * js-yaml did before the move to `yaml` (#174).
 *
 * fixtures/base-corpus.expected.json holds what js-yaml 4.3.2 returned for
 * BASE_DOCS and the first frontmatter sample, saved when the package was dropped.
 * A document added to BASE_DOCS needs its expected value written by hand. Dates
 * and the empty document have tests of their own, because js-yaml's results for
 * them do not fit in JSON.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseYaml, stringifyBaseConfig } from '../src/utils/yaml-bridge';
import { BASE_DOCS, FRONTMATTER_DOCS } from './fixtures/base-corpus';

const EXPECTED = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/base-corpus.expected.json'), 'utf8'),
) as Record<string, unknown>;

describe('yaml-bridge parse', () => {
  it.each([...BASE_DOCS, FRONTMATTER_DOCS[0]])('reads as js-yaml did: $name', ({ name, yaml }) => {
    expect(Object.keys(EXPECTED)).toContain(name);
    expect(parseYaml(yaml)).toEqual(EXPECTED[name]);
  });

  it('reads an empty document as null, which callers treat as no data', () => {
    // js-yaml gave undefined. parseFrontmatter turns both into {}, and an empty
    // .base file is invalid either way because it has no views.
    expect(parseYaml('')).toBeNull();
  });

  it('keeps dates as strings that new Date() reads correctly', () => {
    // js-yaml gave Date objects. Obsidian's metadata cache is the main source of
    // frontmatter, expression-evaluator.ts converts date-like keys itself, and
    // .base files hold no dates.
    const { due, created } = parseYaml(FRONTMATTER_DOCS[1].yaml) as { due: string; created: string };
    expect(due).toBe('2026-05-16');
    expect(new Date(due).toISOString()).toBe('2026-05-16T00:00:00.000Z');
    expect(new Date(created).toISOString()).toBe('2026-01-02T10:30:00.000Z');
  });
});

describe('yaml-bridge — known, accepted divergences from js-yaml (#174)', () => {
  // These differences are real but not exercised by `.base` configs or note
  // frontmatter in practice. Asserting them documents the boundary so a
  // future change into this territory is a deliberate, tested decision.

  it('keeps a merge key as written, where js-yaml resolved it', () => {
    const doc = ['base: &b', '  a: 1', 'derived:', '  <<: *b', '  c: 2'].join('\n');
    const { derived } = parseYaml(doc) as { derived: unknown };
    expect(derived).toEqual({ '<<': { a: 1 }, c: 2 });
  });

  it('resolves anchors and aliases', () => {
    expect(parseYaml(['x: &v hello', 'y: *v'].join('\n'))).toEqual({ x: 'hello', y: 'hello' });
  });
});

describe('yaml-bridge stringifyBaseConfig — option fidelity (#174)', () => {
  it('round-trips every base doc through serialize → parse', () => {
    for (const { yaml } of BASE_DOCS) {
      const obj = parseYaml(yaml);
      expect(parseYaml(stringifyBaseConfig(obj))).toEqual(obj);
    }
  });

  it('never wraps long lines (js-yaml lineWidth:-1 → yaml lineWidth:0)', () => {
    const longValue = 'x'.repeat(400);
    const out = stringifyBaseConfig({ note: longValue });
    // the 400-char value must remain on a single physical line
    expect(out.split('\n').some((l) => l.length >= 400)).toBe(true);
  });

  it('emits no anchors/aliases for duplicated objects (js-yaml noRefs)', () => {
    const shared = { type: 'table', name: 'Shared' };
    const out = stringifyBaseConfig({ views: [shared, shared] });
    expect(out).not.toMatch(/[*&]/);
    // and it still round-trips to two equivalent entries
    const parsed = parseYaml(out) as { views: unknown[] };
    expect(parsed.views).toEqual([shared, shared]);
  });
});
