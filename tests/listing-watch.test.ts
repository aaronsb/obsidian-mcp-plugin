/**
 * scripts/listing-watch.mjs fails when Obsidian users can no longer find the
 * plugin. The tests run the real script and feed it data: URLs, or a local
 * server where the HTTP status matters, so no outside network is involved.
 */
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../scripts/listing-watch.mjs');
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const dataUrl = (value: unknown) => `data:application/json,${encodeURIComponent(JSON.stringify(value))}`;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listing-'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'plugin', version: '1.0.0' }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function watch(options: { tag?: string; changed?: string; list?: unknown; listUrl?: string; args?: string[] }) {
  const latest = { tag_name: options.tag ?? '1.0.0', updated_at: options.changed ?? hoursAgo(48) };
  const result = spawnSync('node', [SCRIPT, ...(options.args ?? [])], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_ACTIONS: '',
      LISTING_LATEST_URL: dataUrl(latest),
      LISTING_LIST_URL: options.listUrl ?? dataUrl(options.list ?? [{ id: 'other' }, { id: 'plugin' }]),
    },
  });
  return { code: result.status, out: result.stdout };
}

test('passes when the plugin is listed at the stable version', () => {
  expect(watch({})).toEqual({ code: 0, out: expect.stringContaining('OK') });
});

test('fails when manifest.json is ahead of the stable release, even while still listed', () => {
  const { code, out } = watch({ tag: '0.9.0' });
  expect(code).toBe(1);
  expect(out).toContain('manifest.json says 1.0.0');
});

test('fails when the plugin is missing a day after the release', () => {
  expect(watch({ list: [{ id: 'other' }] }).code).toBe(1);
});

test('waits while the list catches up with a fresh promotion', () => {
  expect(watch({ list: [{ id: 'other' }], changed: hoursAgo(3) })).toEqual({
    code: 0,
    out: expect.stringContaining('Waiting'),
  });
});

test('reports a changed list format apart from a delisting', () => {
  expect(watch({ list: { plugins: [] } }).code).toBe(3);
});

test('does not fail when the list cannot be reached', () => {
  expect(watch({ listUrl: 'http://127.0.0.1:1/' })).toEqual({ code: 0, out: expect.stringContaining('Inconclusive') });
});

test('checks only the version for a pull request', () => {
  expect(watch({ list: [{ id: 'other' }], args: ['--version-only'] }).code).toBe(0);
});

describe('when a source answers with an error', () => {
  let server: http.Server;
  let base: string;
  beforeEach(async () => {
    server = http.createServer((req, res) => {
      res.statusCode = Number(req.url?.slice(1));
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  const exitCode = (urls: Record<string, string>) =>
    new Promise((resolve) => {
      const env = {
        ...process.env,
        LISTING_LATEST_URL: dataUrl({ tag_name: '1.0.0', updated_at: hoursAgo(48) }),
        LISTING_LIST_URL: dataUrl([{ id: 'plugin' }]),
        ...urls,
      };
      spawn('node', [SCRIPT], { cwd: dir, env, stdio: 'ignore' }).on('close', resolve);
    });

  test.each([
    ['no stable release exists', 'LISTING_LATEST_URL', 404, 1],
    ['the list has moved', 'LISTING_LIST_URL', 404, 3],
    ['the list is briefly down', 'LISTING_LIST_URL', 503, 0],
    ['GitHub limits the requests', 'LISTING_LATEST_URL', 403, 0],
  ])('%s', async (_name, variable, status, expected) => {
    expect(await exitCode({ [variable]: `${base}/${status}` })).toBe(expected);
  });
});
