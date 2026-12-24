import { App } from 'obsidian';
import { ExpressionEvaluator } from '../src/utils/expression-evaluator';
import { makeNoteContext } from './fixtures/base-corpus';

function evaluate(expression: string): unknown {
  const context = makeNoteContext();
  context.cache = { tags: [{ tag: '#project/alpha' }, { tag: '#Urgent' }] } as typeof context.cache;
  return new ExpressionEvaluator(new App()).evaluate(expression, context);
}

describe('file.hasTag()', () => {
  it.each([
    ['file.hasTag("project")', true],
    ['file.hasTag("#project")', true],
    ['file.hasTag("project/alpha")', true],
    ['file.hasTag("urgent")', true],
    ['file.hasTag("missing", "PROJECT")', true],
    ['file.hasTag("proj")', false],
    ['file.hasTag("alpha")', false],
    ['file.hasTag("project/alpha/one")', false]
  ])('%s is %s', (expression, expected) => {
    expect(evaluate(expression)).toBe(expected);
  });
});
