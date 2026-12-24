/** When the filtered view asks Obsidian, and how often it filters. Its results are covered by the exclusion matrix. */
import { App } from 'obsidian';
import { readableApp } from '../../src/security/readable-app';

function setUp(keepLinks: boolean) {
  const asked: string[] = [];
  const find = (path: string) => { asked.push(path); return { path }; };
  const app = {
    vault: { getAbstractFileByPath: find, getFileByPath: find },
    metadataCache: { resolvedLinks: { 'a.md': {}, 'b.md': {} } },
  } as unknown as App;
  const hidden = new Set(['b.md', 'file:/etc/passwd']);
  let checks = 0;
  const rules = { hasPathRules: () => true, canRead: (path: string) => { checks++; return !hidden.has(path); } };
  return { view: readableApp(app, rules, { keepLinks }), asked, hidden, checks: () => checks };
}

describe('readableApp', () => {
  it('does not ask Obsidian for a path that agents may not read', () => {
    const { view, asked } = setUp(false);
    expect(view.vault.getAbstractFileByPath('file:/etc/passwd')).toBeNull();
    expect(view.vault.getFileByPath('b.md')).toBeNull();
    expect(asked).toEqual([]);
    expect(view.vault.getFileByPath('a.md')).toEqual({ path: 'a.md' });
  });

  it('filters the links once for a view made for one call', async () => {
    const { view, checks } = setUp(true);
    for (let note = 0; note < 5; note++) {
      expect(Object.keys(view.metadataCache.resolvedLinks)).toEqual(['a.md']);
      await Promise.resolve();
    }
    expect(checks()).toBe(2);
  });

  it('sees a changed rule at once in a long-lived view', async () => {
    const { view, hidden } = setUp(false);
    expect(Object.keys(view.metadataCache.resolvedLinks)).toEqual(['a.md']);
    await Promise.resolve();
    hidden.add('a.md');
    expect(Object.keys(view.metadataCache.resolvedLinks)).toEqual([]);
  });
});
