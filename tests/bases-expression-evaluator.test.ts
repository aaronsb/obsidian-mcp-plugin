/**
 * Differential corpus for the ADR-201 sandboxed evaluator (#180).
 *
 * EVAL_CASES is the behavioural-parity contract: these expectations were
 * locked in PR1 against the old `new Function` path and must keep passing
 * unchanged now that expression-eval backs the evaluator — that equivalence
 * IS the migration's safety proof.
 *
 * The SECURITY block is the inverted half: the sandbox-escape expressions
 * that executed arbitrary JS under `new Function` must now all fail closed —
 * never a function, never the real global, never a computed value.
 */

import { App, TFile } from 'obsidian';
import { BasesAPI } from '../src/utils/bases-api';
import { ExpressionEvaluator } from '../src/utils/expression-evaluator';
import {
  EVAL_CASES,
  SECURITY_EXPRESSIONS,
  makeNoteContext,
} from './fixtures/base-corpus';

const evaluator = new ExpressionEvaluator(new App());

describe('ExpressionEvaluator — behavioural baseline (current new Function, ADR-201/#180)', () => {
  for (const { expr, expected } of EVAL_CASES) {
    it(`evaluates: ${expr}`, () => {
      expect(evaluator.evaluate(expr, makeNoteContext())).toEqual(expected);
    });
  }
});

describe('ExpressionEvaluator — sandbox escapes fail closed (ADR-201)', () => {
  // The exact expressions that returned 2/42/99 under `new Function` must now
  // yield the evaluator's safe `false` (denylist throws → existing catch).
  const formerlyExecuting = [
    'constructor.constructor("return 1 + 1")()',
    '({}).constructor.constructor("return 42")()',
    '(1).constructor.constructor("return 99")()',
  ];

  for (const expr of formerlyExecuting) {
    it(`no longer executes: ${expr}`, () => {
      expect(evaluator.evaluate(expr, makeNoteContext())).toBe(false);
    });
  }

  it('no SECURITY_EXPRESSIONS entry reaches a function, the real global, or a value', () => {
    for (const expr of SECURITY_EXPRESSIONS) {
      const result = evaluator.evaluate(expr, makeNoteContext());
      // The security property: never a callable, never the real globalThis,
      // and never a "successful" computed value — only the safe failure
      // sentinels (false from the catch, or an unresolved-identifier undefined
      // that carries no global reach).
      expect(typeof result).not.toBe('function');
      expect(result).not.toBe(globalThis);
      expect(result === false || result === undefined || result === null).toBe(
        true,
      );
    }
  });
});

/**
 * Escapes that got past checks on written-out names. Each would run CODE, which
 * leaves a mark, so a test fails if any code runs whatever the result looks like.
 */
describe('ExpressionEvaluator — no expression runs code', () => {
  const CODE = "'globalThis.basesEscape = true; return 42'";
  const marked = globalThis as { basesEscape?: boolean };
  afterEach(() => { delete marked.basesEscape; });

  // An object whose text is 'a' when it is checked and 'constructor' when it is used.
  const shifting = (define: string) => `${define}('toString', ([]).shift.bind([`
    + "('a').toString.bind('a'), ('constructor').toString.bind('constructor'), "
    + "('a').toString.bind('a'), ('constructor').toString.bind('constructor')]))";
  const ESCAPES = [
    `${shifting('note.__defineGetter__')} || note[note][note](${CODE})()`,
    `${shifting('file.__defineGetter__')} || file[file][file](${CODE})()`,
    `${shifting('__defineGetter__')} || note[note][note](${CODE})()`,
    `constructor.constructor(${CODE})()`,
    `now.constructor(${CODE})()`,
    `note["constructor"]["constructor"](${CODE})()`,
    `note[["constructor"]][["constructor"]](${CODE})()`,
    `note[list("constructor")][list("constructor")](${CODE})()`,
    `now[string("constr") + "uctor"](${CODE})()`,
    `([${CODE}]).map(file.hasTag.constructor)`,
    `([${CODE}]).map(file.hasTag[["constructor"]])`,
    `(${CODE}).replace(${CODE}, file.hasTag[["constructor"]])()`,
    `file.hasTag[["constructor"]](${CODE})()`,
    `(" now")(${CODE})`,
    `now.bind.call(now[["constructor"]], note, ${CODE})()`,
  ];

  it.each(ESCAPES)('refuses %s', (expr) => {
    expect(evaluator.evaluate(expr, makeNoteContext())).toBe(false);
    expect(marked.basesEscape).toBeUndefined();
  });

  it.each(['filters', 'formulas'])('refuses one in the %s of a .base file', async (place) => {
    const file = { path: 'evil.base', extension: 'base', basename: 'evil', name: 'evil.base', stat: { size: 1, ctime: 0, mtime: 0 } };
    const note = { ...file, path: 'a.md', extension: 'md', basename: 'a', name: 'a.md' };
    const files = [file, note].map((f) => Object.assign(Object.create(TFile.prototype), f));
    const expr = JSON.stringify(ESCAPES[0]);
    const app = {
      vault: {
        getAbstractFileByPath: (path: string) => files.find((f) => f.path === path), getMarkdownFiles: () => [files[1]],
        read: async () => `${place === 'filters' ? `filters: ${expr}` : `formulas:\n  x: ${expr}`}\nviews:\n  - type: table\n    name: v\n`,
      },
      metadataCache: { getFileCache: () => ({ frontmatter: { status: 'x' } }), trigger: () => undefined },
    } as unknown as App;
    const { notes } = await new BasesAPI(app, () => true).queryBase('evil.base');
    expect(notes).toHaveLength(place === 'filters' ? 0 : 1);
    expect(marked.basesEscape).toBeUndefined();
  });

  it.each([
    'file.hasTag', 'title.bind(1)', 'note.apply()', 'tags.push("x")', '(done ? now : today)()', 'due.setDate(1)', 'tags.map(string)', 'file["hasTag"]("q2")',
    'note[note]', 'tags[tags]', 'note[file]', 'status[null]', 'a; b',
  ])('refuses %s, which is outside the rules', (expr) => {
    expect(evaluator.evaluate(expr, makeNoteContext())).toBe(false);
  });
});

describe('ExpressionEvaluator — ordinary expressions still work', () => {
  it.each([
    ['title.toLowerCase().includes("plan")', true],
    ['title.split(" ")[0]', 'Quarterly'],
    ['title.replace("Plan", "Goals")', 'Quarterly Goals'],
    ['title.length', 14],
    ['tags[tags.length - 1]', 'q2'],
    ['tags.join(", ")', 'project, q2'],
    ['tags.includes("q2") && !tags.includes("q3")', true],
    ['note["sta" + "tus"]', 'active'],
    ['(priority / 7).toFixed(2) + "%"', '0.43%'],
    ['string(priority).padStart(3, "0")', '003'],
    ['due.getUTCFullYear()', 2026],
    ['file.ctime.toISOString().slice(0, 10)', '2026-01-01'],
    ['("★").repeat(priority)', '★★★'],
    ['tags.toReversed()[0]', 'q2'],
    ['missing', undefined],
    ['missing || "none"', 'none'],
  ])('%s', (expr, expected) => {
    expect(evaluator.evaluate(expr, makeNoteContext())).toEqual(expected);
  });

  it.each([
    ['tags.reverse()[0]', 'q2'], ['meta.items.sort()[0]', 1], ['note.meta.items.reverse()[0]', 2], ['matrix[0].sort()[0]', 1],
    ['list(matrix[0]).reverse()[0]', 2], ['formula.rows.sort()[0]', 1], ['formula.rows.reverse()[0]', 2],
  ])('%s leaves the list it is called on unchanged', (expr, expected) => {
    const context = makeNoteContext();
    Object.assign(context.frontmatter, { meta: { items: [3, 1, 2] }, matrix: [[3, 1, 2]] });
    context.formulas = { rows: [3, 1, 2] };
    const before = JSON.stringify([context.frontmatter, context.formulas]);
    expect(evaluator.evaluate(expr, context)).toBe(expected);
    expect(JSON.stringify([context.frontmatter, context.formulas])).toBe(before);
  });

  it('a note property does not replace a function or object of the same name', () => {
    const context = makeNoteContext();
    Object.assign(context.frontmatter, { date: '2026-01-05', file: 'x', list: 'y', ' date': 'z', ' key': 'z' });
    expect(evaluator.evaluate('(date(due) - date("2026-12-21")) / 86400000', context)).toBe(10);
    expect(evaluator.evaluate('file.hasTag("project")', context)).toBe(true);
    expect(evaluator.evaluate('list + note.file', context)).toBe('yx');
    expect(evaluator.evaluate('tags[0]', context)).toBe('project');
  });

  it('a formula that returns all formulas can be turned into JSON', () => {
    const context = makeNoteContext();
    context.formulas = {};
    context.formulas.all = evaluator.evaluate('formula', context);
    expect(() => JSON.stringify(context.formulas)).not.toThrow();
  });
});
