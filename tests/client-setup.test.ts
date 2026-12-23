import * as fs from 'node:fs';
import * as path from 'node:path';
import { getClientSetups } from '../src/utils/client-setup';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const ADDRESS = 'http://localhost:3001/mcp';
const documented = getClientSetups({ url: ADDRESS, apiKey: 'YOUR_API_KEY' });
const withSnippets = documented.filter((setup) => setup.snippet !== undefined);

/** The section of docs/clients.md headed by the client's name. */
function section(name: string): string {
  const [, rest] = read('docs/clients.md').split(`\n### ${name}\n`);
  return rest?.split(/\n##+ /)[0] ?? '';
}

describe('client setups', () => {
  it.each(documented)('$name has its own section in the client guide', ({ name }) => {
    expect(section(name)).not.toBe('');
  });

  it.each(withSnippets)('the guide shows the same $name setup as the settings page', ({ name, snippet }) => {
    expect(section(name)).toContain(`\n${snippet}\n\`\`\``);
  });

  it('the README shows the same Claude Code command', () => {
    expect(read('README.md')).toContain(documented.find(({ id }) => id === 'claude-code')?.snippet);
  });

  it.each(withSnippets)('$name gets the address and the key', ({ snippet }) => {
    expect(snippet).toContain(ADDRESS);
    expect(snippet).toContain('Bearer YOUR_API_KEY');
  });

  it.each(getClientSetups({ url: ADDRESS }).filter(({ snippet }) => snippet !== undefined))(
    '$name sends no Authorization header when authentication is off',
    ({ snippet }) => {
      expect(snippet).toContain(ADDRESS);
      expect(snippet).not.toMatch(/authorization|bearer|headers?\b/i);
    },
  );

  it('never wraps an entry in a transport block, which clients reject (#124)', () => {
    for (const file of ['README.md', 'docs/clients.md', 'src/main.ts']) {
      expect(read(file)).not.toMatch(/"transport"\s*:\s*\{/);
    }
  });
});

describe('README links into the client guide', () => {
  const slug = (heading: string) => heading.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-');
  const anchors = [...read('docs/clients.md').matchAll(/^#+ (.+)$/gm)].map(([, heading]) => slug(heading));
  const links = [...`${read('README.md')}${read('docs/clients.md')}`.matchAll(/\]\((?:docs\/clients\.md)?#([\w-]+)\)/g)]
    .map(([link, anchor]) => ({ link, anchor }))
    .filter(({ link, anchor }) => link.includes('clients.md') || !read('README.md').includes(`(#${anchor})`));

  it.each(links)('#$anchor exists', ({ anchor }) => {
    expect(anchors).toContain(anchor);
  });
});
