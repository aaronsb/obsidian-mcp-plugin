#!/usr/bin/env node
// Cut and promote releases without ever putting an unpromoted version on main.
//
// Obsidian's community directory reads manifest.json at the head of main and
// drops the plugin from the in-app list when that version is not the stable
// "Latest" release. So the bump commit lives on release/X.Y.Z while the release
// is a prerelease, and reaches main only when the release is promoted.
//
//   node scripts/release.mjs cut patch|minor|major
//   node scripts/release.mjs promote [X.Y.Z]
//
// Both work in a temporary worktree, so the checkout you run them from keeps its
// branch and files.
//
// References:
// - ADR-301: why the version on main waits for promotion.
// - ADR-300: the prerelease/promote flow this carries out.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

class ReleaseError extends Error {}
const fail = (message) => { throw new ReleaseError(message); };

function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    const detail = `${error.stderr ?? ''}${error.stdout ?? ''}`.trim() || error.message;
    return fail(`${cmd} ${args.join(' ')} failed:\n${detail}`);
  }
}
const git = (args, cwd) => run('git', args, cwd);
const versionAt = (ref) => JSON.parse(git(['show', `${ref}:manifest.json`])).version;

function compare(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

function releaseTags() {
  return git(['tag', '--list']).split('\n').filter((tag) => SEMVER.test(tag)).sort(compare);
}

function inWorktree(ref, work) {
  const parent = mkdtempSync(join(tmpdir(), 'release-'));
  const dir = join(parent, 'tree');
  git(['worktree', 'add', '--quiet', '--detach', dir, ref]);
  try {
    return work(dir);
  } finally {
    git(['worktree', 'remove', '--force', dir]);
    rmSync(parent, { recursive: true, force: true });
  }
}

function cut(level) {
  if (!['patch', 'minor', 'major'].includes(level)) fail('Usage: release.mjs cut patch|minor|major');
  git(['fetch', '--quiet', '--tags', 'origin', 'main']);
  if (git(['status', '--porcelain', '--untracked-files=no'])) {
    fail('There are uncommitted changes. Commit or stash them first.');
  }
  if (git(['rev-parse', 'HEAD']) !== git(['rev-parse', 'origin/main'])) {
    fail('Releases are cut from main. Check out main and bring it level with origin/main first.');
  }

  // Main holds the stable version, so an unpromoted release is only visible as a tag.
  const base = [versionAt('origin/main'), ...releaseTags()].sort(compare).at(-1);
  const [major, minor, patch] = base.split('.').map(Number);
  const version = {
    major: `${major + 1}.0.0`,
    minor: `${major}.${minor + 1}.0`,
    patch: `${major}.${minor}.${patch + 1}`,
  }[level];
  const branch = `release/${version}`;

  inWorktree('origin/main', (dir) => {
    run('npm', ['version', version, '--no-git-tag-version'], dir); // also runs sync-version.mjs
    const { minAppVersion } = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const versionsFile = join(dir, 'versions.json');
    const versions = { ...JSON.parse(readFileSync(versionsFile, 'utf8')), [version]: minAppVersion };
    writeFileSync(versionsFile, JSON.stringify(versions, null, 2) + '\n');
    git(['commit', '--quiet', '--all', '-m', `chore: Bump version to ${version}`], dir);
    git(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], dir);
  });
  run('gh', ['workflow', 'run', 'release.yml', '--ref', branch,
    '--field', `release_notes=${process.env.RELEASE_NOTES ?? ''}`]);

  console.log(`Building prerelease ${version} from ${branch}. main stays at ${versionAt('origin/main')}.`);
  console.log(`When it is proven, run: make promote TAG=${version}`);
}

function promote(requested) {
  git(['fetch', '--quiet', '--tags', 'origin', 'main']);
  const current = versionAt('origin/main');
  const tag = requested || releaseTags().at(-1);
  if (!tag || !SEMVER.test(tag)) fail(`Not a release version: ${tag ?? '(none)'}`);
  if (!releaseTags().includes(tag)) fail(`There is no tag ${tag}. Has the release workflow finished?`);
  if (compare(tag, current) < 0) fail(`main is already at ${current}, which is newer than ${tag}.`);
  if (versionAt(`refs/tags/${tag}`) !== tag) {
    fail(`manifest.json at tag ${tag} says ${versionAt(`refs/tags/${tag}`)}. The directory needs them to match.`);
  }

  inWorktree('origin/main', (dir) => {
    // Merge first: a conflict must stop the promotion before users see it.
    try {
      git(['merge', '--quiet', '--no-ff', '-m', `chore: Promote ${tag} to stable`, `refs/tags/${tag}`], dir);
    } catch (error) {
      fail(`${tag} does not merge into main, so nothing was promoted. ` +
        `Cut a new release from main and promote that instead.\n${error.message}`);
    }
    const merged = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version;
    if (merged !== tag) fail(`Merging ${tag} left manifest.json at ${merged}. Nothing was promoted.`);

    // Stable before the push, so main never names a version that is still a prerelease.
    run('gh', ['release', 'edit', tag, '--prerelease=false', '--latest']);
    try {
      git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], dir);
    } catch (error) {
      fail(`${tag} is now stable, but main could not be updated and still says ${current}. ` +
        `Run "make promote TAG=${tag}" again to finish.\n${error.message}`);
    }
  });

  if (git(['ls-remote', '--heads', 'origin', `release/${tag}`])) {
    git(['push', '--quiet', 'origin', '--delete', `release/${tag}`]);
  }
  console.log(`${tag} is the stable Latest release, and main is at ${tag}. Run git pull to update your checkout.`);
}

const [command, argument] = process.argv.slice(2);
try {
  if (command === 'cut') cut(argument);
  else if (command === 'promote') promote(argument);
  else fail('Usage: release.mjs cut patch|minor|major | promote [X.Y.Z]');
} catch (error) {
  if (!(error instanceof ReleaseError)) throw error;
  console.error(`❌ ${error.message}`);
  process.exit(1);
}
