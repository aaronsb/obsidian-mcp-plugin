import { App, TFile } from 'obsidian';
import { BasesAPI } from '../src/utils/bases-api';

const DAY = 86400000;

function setUp(formulas: Record<string, string>, frontmatter: Record<string, unknown>) {
  const file = (path: string) => Object.assign(Object.create(TFile.prototype), {
    path, name: path, basename: path.split('.')[0], extension: path.split('.')[1], stat: { size: 1, ctime: 0, mtime: 0 },
  }) as TFile;
  const [base, note] = [file('all.base'), file('a.md')];
  const yaml = ['formulas:', ...Object.entries(formulas).map(([name, text]) => `  ${name}: '${text}'`), 'views:', '  - type: table', '    name: v'].join('\n');
  const app = {
    vault: { getAbstractFileByPath: () => base, getMarkdownFiles: () => [note], read: async () => yaml },
    metadataCache: { getFileCache: () => ({ frontmatter }), trigger: () => undefined },
  } as unknown as App;
  const bases = new BasesAPI(app, () => true);
  return async () => (await bases.queryBase('all.base')).notes[0].formulas;
}

describe('Bases formulas', () => {
  it('follow a change to the note', async () => {
    const note = { price: 2 };
    const formulas = setUp({ total: 'price * 10' }, note);
    expect(await formulas()).toEqual({ total: 20 });
    note.price = 3;
    expect(await formulas()).toEqual({ total: 30 });
  });

  it('show the examples from the reference with working dates', async () => {
    const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
    const note = { due_date: inDays(2) };
    const formulas = setUp({ soon: 'due_date < number(today()) + 7 * 86400000' }, note);
    expect(await formulas()).toEqual({ soon: true });
    note.due_date = inDays(30);
    expect(await formulas()).toEqual({ soon: false });
  });
});
