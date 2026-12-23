/**
 * scripts/release.mjs keeps an unpromoted version off main, because Obsidian
 * delists the plugin when manifest.json on main is not the stable release.
 *
 * These tests run the real script against a throwaway repository with a bare
 * origin. `gh` is a stand-in on PATH that logs each call together with the
 * version on origin/main at that moment, which is what pins the ordering. It keeps the
 * Latest release in a file and fails any call that matches GH_FAIL.
 *
 * References:
 * - ADR-301: why the version on main waits for promotion.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');

let tmp: string;
let repo: string;
let origin: string;
let env: NodeJS.ProcessEnv;

function git(args: string[], cwd = repo): string {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function release(...args: string[]) {
  return spawnSync('node', [path.join(ROOT, 'scripts/release.mjs'), ...args], { cwd: repo, env, encoding: 'utf8' });
}

const jsonAt = (ref: string, file: string) => JSON.parse(git(['show', `${ref}:${file}`], origin));
const ghCalls = () => fs.readFileSync(path.join(tmp, 'gh.log'), 'utf8').trim().split('\n').filter(Boolean);
const latest = () => fs.readFileSync(path.join(tmp, 'latest'), 'utf8').trim();
const edits = () => ghCalls().filter((call) => call.includes('release edit'));
const branches = () => git(['branch', '--format=%(refname:short)'], origin).split('\n').sort();

/** What release.yml does with a release branch: tag its head. */
const workflowTags = (version: string) => git(['tag', version, `release/${version}`], origin);

function commitOnMain(file: string, content: string) {
  fs.writeFileSync(path.join(repo, file), content);
  git(['add', file]);
  git(['commit', '-q', '-m', `change ${file}`]);
  git(['push', '-q', 'origin', 'main']);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-test-'));
  repo = path.join(tmp, 'repo');
  origin = path.join(tmp, 'origin.git');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(tmp, 'gh.log'), '');
  fs.writeFileSync(path.join(tmp, 'latest'), '1.0.0\n');
  fs.writeFileSync(
    path.join(bin, 'gh'),
    `#!/bin/sh\nv=$(git --git-dir='${origin}' show main:manifest.json | grep '"version"' | tr -dc '0-9.')\n` +
      `echo "main=$v $*" >> '${tmp}/gh.log'\n` +
      `case "$*" in $GH_FAIL) echo 'gh is down' >&2; exit 1;; esac\n` +
      `case "$1 $2" in 'api repos/{owner}/{repo}/releases/latest') cat '${tmp}/latest';; 'release edit') echo "$3" > '${tmp}/latest';; esac\n`,
    { mode: 0o755 },
  );
  env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    RELEASE_NOTES: '',
    GH_FAIL: 'nothing',
  };
  fs.writeFileSync(
    path.join(tmp, 'gitconfig'),
    '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n',
  );

  fs.mkdirSync(path.join(repo, 'mcpb'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src'));
  const write = (file: string, data: unknown) =>
    fs.writeFileSync(path.join(repo, file), JSON.stringify(data, null, 2) + '\n');
  write('package.json', {
    name: 'plugin', version: '1.0.0', description: 'd', scripts: { version: 'node sync-version.mjs && git add manifest.json' },
  });
  write('manifest.json', { id: 'plugin', version: '1.0.0', minAppVersion: '1.13.0', description: 'd' });
  write('mcpb/manifest.json', { version: '1.0.0' });
  write('versions.json', { '1.0.0': '1.13.0' });
  fs.writeFileSync(path.join(repo, 'src/version.ts'), '');
  fs.copyFileSync(path.join(ROOT, 'sync-version.mjs'), path.join(repo, 'sync-version.mjs'));

  git(['init', '-q', '--bare', origin], tmp);
  git(['init', '-q']);
  git(['add', '.']);
  git(['commit', '-q', '-m', 'start']);
  git(['tag', '1.0.0']);
  git(['remote', 'add', 'origin', origin]);
  git(['push', '-q', 'origin', 'main', '--tags']);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('cut', () => {
  test('puts the bump on a release branch and leaves main at the stable version', () => {
    const before = git(['rev-parse', 'main'], origin);
    const result = release('cut', 'patch');

    expect(result.stderr).toBe('');
    expect(git(['rev-parse', 'main'], origin)).toBe(before);
    for (const file of ['package.json', 'manifest.json', 'mcpb/manifest.json']) {
      expect(jsonAt('release/1.0.1', file).version).toBe('1.0.1');
    }
    expect(jsonAt('release/1.0.1', 'versions.json')).toEqual({ '1.0.0': '1.13.0', '1.0.1': '1.13.0' });
    expect(ghCalls()).toEqual(['main=1.0.0 workflow run release.yml --ref release/1.0.1 --raw-field release_notes=']);
  });

  test('counts up from an unpromoted prerelease, which main does not show', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    release('cut', 'patch');
    expect(branches()).toEqual(['main', 'release/1.0.1', 'release/1.0.2']);
  });

  test('names both ways forward when an earlier build never produced a release', () => {
    release('cut', 'patch');
    const result = release('cut', 'patch');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('make publish TAG=1.0.1');
    expect(result.stderr).toContain('git push origin --delete release/1.0.1');
  });

  test('says how to start the build when GitHub does not accept it', () => {
    env.GH_FAIL = 'workflow run*';
    const result = release('cut', 'patch');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('make publish TAG=1.0.1');
  });

  test('refuses to release a checkout that is not main', () => {
    git(['commit', '-q', '--allow-empty', '-m', 'unpushed']);
    const result = release('cut', 'patch');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Releases are cut from main');
    expect(ghCalls()).toEqual([]);
  });

  test('leaves the checkout on its branch with no stray worktree', () => {
    release('cut', 'minor');
    expect(git(['branch', '--show-current'])).toBe('main');
    expect(git(['worktree', 'list']).split('\n')).toHaveLength(1);
  });
});

describe('promote', () => {
  test('makes the release stable before main names its version', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    const result = release('promote', '1.0.1');

    expect(result.stderr).toBe('');
    expect(edits()).toEqual(['main=1.0.0 release edit 1.0.1 --prerelease=false --latest']);
    expect(jsonAt('main', 'manifest.json').version).toBe('1.0.1');
    expect(jsonAt('main', 'versions.json')['1.0.1']).toBe('1.13.0');
    expect(branches()).toEqual(['main']);
  });

  test('keeps work that landed on main after the cut', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    commitOnMain('feature.txt', 'later work');
    release('promote', '1.0.1');
    expect(git(['show', 'main:feature.txt'], origin)).toBe('later work');
    expect(jsonAt('main', 'manifest.json').version).toBe('1.0.1');
  });

  test('takes the newest prerelease by default, skipping one that was never promoted', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    release('cut', 'patch');
    workflowTags('1.0.2');
    release('promote');
    expect(jsonAt('main', 'manifest.json').version).toBe('1.0.2');
    expect(jsonAt('main', 'versions.json')).toEqual({ '1.0.0': '1.13.0', '1.0.2': '1.13.0' });
  });

  test('is not blocked by edits beside the version, which it keeps', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    commitOnMain('manifest.json', JSON.stringify({ ...jsonAt('main', 'manifest.json'), minAppVersion: '1.14.0' }, null, 2) + '\n');
    expect(release('promote', '1.0.1').stderr).toBe('');
    expect(jsonAt('main', 'manifest.json')).toMatchObject({ version: '1.0.1', minAppVersion: '1.14.0' });
    expect(jsonAt('main', 'versions.json')['1.0.1']).toBe('1.13.0');
  });

  test('leaves other open prereleases promotable', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    release('cut', 'minor');
    workflowTags('1.1.0');
    release('promote', '1.0.1');
    expect(release('promote', '1.1.0').stderr).toBe('');
    expect(jsonAt('main', 'manifest.json').version).toBe('1.1.0');
    expect(Object.keys(jsonAt('main', 'versions.json'))).toEqual(['1.0.0', '1.0.1', '1.1.0']);
  });

  // A lockfile is also touched by the bump, so its name alone does not give a fix away.
  test.each(['hotfix.txt', 'versions.json'])('refuses a tag whose branch also changed %s', (file) => {
    release('cut', 'patch');
    git(['fetch', '-q', 'origin']);
    git(['switch', '-q', 'release/1.0.1']);
    fs.appendFileSync(path.join(repo, file), '\n');
    git(['add', file]);
    git(['commit', '-q', '-m', 'fix only on the release branch']);
    git(['push', '-q', 'origin', 'release/1.0.1']);
    workflowTags('1.0.1');
    expect(release('promote', '1.0.1').stderr).toContain('fix only on the release branch');
    expect(edits()).toEqual([]);
  });

  test('promotes a release whose branch was merged by mistake and reverted', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    git(['fetch', '-q', '--tags', 'origin']);
    git(['merge', '-q', '--no-ff', '-m', 'mistake', '1.0.1']);
    git(['revert', '--no-edit', '-m', '1', 'HEAD']);
    git(['push', '-q', 'origin', 'main']);
    expect(release('promote', '1.0.1').stderr).toBe('');
    expect(jsonAt('main', 'manifest.json').version).toBe('1.0.1');
  });

  test('stops when the Latest release cannot be read', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    env.GH_FAIL = 'api*';
    expect(release('promote', '1.0.1').status).toBe(1);
    expect(edits()).toEqual([]);
  });

  test('changes nothing when the release cannot be made stable', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    env.GH_FAIL = 'release edit*';
    expect(release('promote', '1.0.1').status).toBe(1);
    expect(jsonAt('main', 'manifest.json').version).toBe('1.0.0');
    expect(git(['worktree', 'list']).split('\n')).toHaveLength(1);
  });

  test('says how to finish when main cannot be pushed, and a second run finishes', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    const hook = path.join(origin, 'hooks/pre-receive');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const blocked = release('promote', '1.0.1');
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain('make promote TAG=1.0.1');

    fs.rmSync(hook);
    // An edit beside the version in between must not make this unfinishable.
    commitOnMain('package.json', JSON.stringify({ ...jsonAt('main', 'package.json'), description: 'new' }, null, 2) + '\n');
    expect(release('promote', '1.0.1').status).toBe(0);
    expect(jsonAt('main', 'manifest.json').version).toBe('1.0.1');
  });

  test('does not move Latest back while main is behind a newer stable release', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    release('cut', 'patch');
    workflowTags('1.0.2');
    fs.writeFileSync(path.join(tmp, 'latest'), '1.0.2\n');
    const result = release('promote', '1.0.1');
    expect(result.stderr).toContain('make promote TAG=1.0.2');
    expect(latest()).toBe('1.0.2');
  });

  test('refuses a version older than the stable one', () => {
    release('cut', 'patch');
    workflowTags('1.0.1');
    release('cut', 'patch');
    workflowTags('1.0.2');
    release('promote', '1.0.2');
    const result = release('promote', '1.0.1');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('newer than 1.0.1');
    expect(latest()).toBe('1.0.2');
  });
});
