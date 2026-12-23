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
const VERSION_FILES = [
  'manifest.json', 'mcpb/manifest.json', 'package-lock.json', 'package.json', 'src/version.ts', 'versions.json',
];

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
const manifestAt = (ref) => JSON.parse(git(['show', `${ref}:manifest.json`]));
const versionAt = (ref) => manifestAt(ref).version;
const remoteBranchExists = (branch) => git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]) !== '';
const latestStable = () => run('gh', ['api', 'repos/{owner}/{repo}/releases/latest', '--jq', '.tag_name']);

function compare(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

function releaseTags() {
  return git(['tag', '--list']).split('\n').filter((tag) => SEMVER.test(tag)).sort(compare);
}

function setVersion(dir, version, minAppVersion) {
  run('npm', ['version', version, '--no-git-tag-version', '--allow-same-version'], dir); // also runs sync-version.mjs
  const file = join(dir, 'versions.json');
  const versions = { ...JSON.parse(readFileSync(file, 'utf8')), [version]: minAppVersion };
  writeFileSync(file, JSON.stringify(versions, null, 2) + '\n');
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
  git(['fetch', '--tags', 'origin', 'main']);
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
  if (remoteBranchExists(branch)) {
    fail(`${branch} already exists and has no release yet.\n` +
      `Check for a build still running: gh run list --workflow release.yml\n` +
      `If it failed, build it again: make publish TAG=${version}\n` +
      `Or replace it with what is on main now: git push origin --delete ${branch}, then cut again.`);
  }

  inWorktree('origin/main', (dir) => {
    setVersion(dir, version, manifestAt('origin/main').minAppVersion);
    git(['commit', '--quiet', '--all', '-m', `chore: Bump version to ${version}`], dir);
    git(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], dir);
  });
  try {
    run('gh', ['workflow', 'run', 'release.yml', '--ref', branch,
      '--raw-field', `release_notes=${process.env.RELEASE_NOTES ?? ''}`]);
  } catch (error) {
    fail(`${branch} is ready, but its build did not start. Start it with: make publish TAG=${version}\n${error.message}`);
  }

  console.log(`Building prerelease ${version} from ${branch}. main stays at ${versionAt('origin/main')}.`);
  console.log(`When it is proven, run: make promote TAG=${version}`);
}

function promote(requested) {
  git(['fetch', '--tags', 'origin', 'main']);
  const current = versionAt('origin/main');
  const tag = requested || releaseTags().at(-1);
  if (!tag || !SEMVER.test(tag)) fail(`Not a release version: ${tag ?? '(none)'}`);
  if (!releaseTags().includes(tag)) fail(`There is no tag ${tag}. Has the release workflow finished?`);
  const latest = latestStable();
  for (const stable of [current, latest]) {
    if (SEMVER.test(stable) && compare(tag, stable) < 0) {
      fail(`${stable} is already stable and is newer than ${tag}.` +
        (stable === current ? '' : ` main is still at ${current}, so run: make promote TAG=${stable}`));
    }
  }
  const { version: tagged, minAppVersion } = manifestAt(`refs/tags/${tag}`);
  if (tagged !== tag) fail(`manifest.json at tag ${tag} says ${tagged}. The directory needs them to match.`);

  const makeStable = () => run('gh', ['release', 'edit', tag, '--prerelease=false', '--latest']);
  if (tag === current) {
    makeStable();
  } else {
    // The tag must be main plus the bump commit alone. Anything else on it would
    // ship to users and then be missing from main.
    const tagRef = `refs/tags/${tag}`;
    const commits = git(['log', '--format=%h %s', `origin/main..${tagRef}`]).split('\n').filter(Boolean);
    const extra = git(['diff', '--name-only', `origin/main...${tagRef}`]).split('\n')
      .filter((file) => file && !VERSION_FILES.includes(file));
    if (commits.length > 1 || extra.length) {
      fail(`${tag} contains more than its version bump. Land the changes on main and cut a new release.\n` +
        [...commits, ...extra].join('\n'));
    }

    inWorktree('origin/main', (dir) => {
      // Record the tag as merged, then set the version again on today's main. A text
      // merge would conflict with other prereleases and with edits beside the version.
      git(['merge', '--quiet', '--no-ff', '--no-commit', '--strategy=ours', `refs/tags/${tag}`], dir);
      setVersion(dir, tag, minAppVersion);
      git(['commit', '--quiet', '--all', '-m', `chore: Promote ${tag} to stable`], dir);

      // Stable before the push, so main never names a version that is still a prerelease.
      makeStable();
      try {
        git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], dir);
      } catch (error) {
        fail(`${tag} is now stable, but main could not be updated and still says ${current}. ` +
          `Obsidian can delist the plugin until they match, so run "make promote TAG=${tag}" again.\n${error.message}`);
      }
    });
  }

  if (remoteBranchExists(`release/${tag}`)) {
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
