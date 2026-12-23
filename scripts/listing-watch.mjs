#!/usr/bin/env node
// Check that Obsidian users can still find the plugin in the in-app browser.
//
//   node scripts/listing-watch.mjs                  both checks
//   node scripts/listing-watch.mjs --version-only   skip the directory list
//   ... --stdin                                     read manifest.json from stdin
//
// 1. manifest.json names the stable Latest release. The directory drops the
//    plugin when it does not.
// 2. The plugin is in the community-plugins.json list the app reads.
//
// Exit: 0 fine, or could not reach a source · 1 action needed · 3 a source
// changed shape, so this script needs fixing.
//
// References:
// - ADR-301: why the version on main waits for promotion.

import { readFileSync } from 'node:fs';

const REPO = 'aaronsb/obsidian-mcp-plugin';
const LATEST_URL = process.env.LISTING_LATEST_URL
  ?? `https://api.github.com/repos/${REPO}/releases/latest`;
const LIST_URL = process.env.LISTING_LIST_URL
  ?? 'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-plugins.json';
// Past promotions reached the list within about five hours.
const GRACE_HOURS = 24;

async function getJson(url, missing) {
  const headers = { 'User-Agent': 'listing-watch' };
  if (process.env.GITHUB_TOKEN && url.startsWith('https://api.github.com/')) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  let response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
  } catch (error) {
    return finish(0, `Inconclusive: could not reach ${url} (${error.message}).`);
  }
  if (response.status === 404) return finish(...missing);
  if (!response.ok) return finish(0, `Inconclusive: ${url} answered ${response.status}.`);
  try {
    return await response.json();
  } catch {
    return finish(3, `${url} did not return JSON. Fix scripts/listing-watch.mjs.`);
  }
}

function finish(code, message) {
  const level = code ? 'error' : message.startsWith('OK') ? 'notice' : 'warning';
  console.log(process.env.GITHUB_ACTIONS ? `::${level}::${message}` : message);
  process.exit(code);
}

const manifest = JSON.parse(readFileSync(process.argv.includes('--stdin') ? 0 : 'manifest.json', 'utf8'));
const latest = await getJson(LATEST_URL, [1, 'There is no stable release. Obsidian lists only plugins that have one: run "make promote".']);
if (typeof latest?.tag_name !== 'string') finish(3, 'The latest release has no tag_name. Fix scripts/listing-watch.mjs.');

if (manifest.version !== latest.tag_name) {
  finish(1, `manifest.json says ${manifest.version}, but the stable Latest release is ${latest.tag_name}. ` +
    'Obsidian delists the plugin when these differ. Put the version bump on a release branch with "make release-*", ' +
    'or finish a promotion with "make promote".');
}
if (process.argv.includes('--version-only')) finish(0, `OK: manifest.json matches the stable release ${latest.tag_name}.`);

const list = await getJson(LIST_URL, [3, `${LIST_URL} is gone. Find where Obsidian keeps the list now and fix scripts/listing-watch.mjs.`]);
if (!Array.isArray(list) || !list.some((plugin) => typeof plugin?.id === 'string')) {
  finish(3, 'community-plugins.json is no longer a list of plugins with ids. Fix scripts/listing-watch.mjs.');
}
if (list.some((plugin) => plugin.id === manifest.id)) {
  finish(0, `OK: ${manifest.id} ${manifest.version} is in the community plugin list.`);
}
const hours = (Date.now() - Date.parse(latest.updated_at)) / 3_600_000;
if (hours < GRACE_HOURS) {
  finish(0, `Waiting: ${manifest.id} is not listed yet, ${hours.toFixed(1)} hours after release ${latest.tag_name} last changed.`);
}
finish(1, `${manifest.id} is missing from the community plugin list, although manifest.json matches release ` +
  `${latest.tag_name}. Check the plugin's page in the developer portal on community.obsidian.md for a review error.`);
