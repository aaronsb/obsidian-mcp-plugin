import { App, TFile } from 'obsidian';
import { ObsidianAPI, PatchParams } from '../src/utils/obsidian-api';

async function patch(content: string, params: PatchParams): Promise<string> {
  const file = Object.assign(Object.create(TFile.prototype), { path: 'note.md', extension: 'md' }) as TFile;
  let written = content;
  const api = new ObsidianAPI({
    vault: {
      getAbstractFileByPath: () => file,
      read: async () => content,
      modify: async (_file: TFile, text: string) => { written = text; }
    }
  } as unknown as App);
  await api.patchVaultFile('note.md', params);
  return written;
}

const NOTE = [
  '## Setup',
  'Run this:',
  '```bash',
  '# install the packages',
  'npm ci',
  '```',
  '',
  '## Usage',
  'Text'
].join('\n');

function patchHeading(content: string, operation: string, target = 'Setup'): Promise<string> {
  return patch(content, { targetType: 'heading', target, operation, content: 'NEW' });
}

describe('edit.patch on a section with a code block', () => {
  it('append goes after the code block', async () => {
    expect(await patchHeading(NOTE, 'append')).toBe(NOTE.replace('```\n\n## Usage', '```\n\nNEW\n\n## Usage'));
  });

  it('replace removes the whole code block', async () => {
    expect(await patchHeading(NOTE, 'replace')).toBe('## Setup\n\nNEW\n## Usage\nText');
  });

  it('a comment in a code block is not a target', async () => {
    await expect(patchHeading(NOTE, 'append', 'install the packages')).rejects.toThrow('Heading not found');
  });

  it.each([
    ['tildes', '~~~\n# comment\n```\n# comment\n~~~'],
    ['a longer fence', '````md\n```\n# comment\n```\n# comment\n````'],
    ['an indented fence', '- item\n  ```\n# comment\n  ```']
  ])('knows %s', async (_name, code) => {
    expect(await patchHeading(`# Setup\n${code}\n# Usage`, 'append')).toBe(`# Setup\n${code}\n\nNEW\n# Usage`);
  });

  it('inline code in three backticks does not open a block', async () => {
    expect(await patchHeading('# Setup\n```npm ci``` first\n# Usage', 'append'))
      .toBe('# Setup\n```npm ci``` first\n\nNEW\n# Usage');
  });
});
