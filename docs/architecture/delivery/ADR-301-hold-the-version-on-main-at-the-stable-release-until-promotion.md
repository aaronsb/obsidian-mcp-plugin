---
status: Proposed
date: 2026-12-23
deciders:
  - aaronsb
  - claude
related: [ADR-300]
---

# ADR-301: Hold the version on main at the stable release until promotion

## Context

ADR-300 keeps one `main` branch and separates testers from everyone else with prereleases and `make promote`. Cutting a prerelease also committed the version bump to `main`, so `main` named a version that was not yet stable.

Obsidian reads `main` as a published statement. Its documentation says the directory processes `manifest.json` at the head of the default branch, and that a release must exist with that version. The plugin was dropped from `community-plugins.json`, the list the in-app browser reads, five times between May and December 2026. The history of that file shows each drop within about 15 hours of a version bump on `main`:

| Dropped (UTC) | Version on main | State of that version | Relisted |
|---|---|---|---|
| 2026-05-19 | 0.11.29 | not promoted until 2026-05-21 | 2026-05-21 |
| 2026-06-06 | 0.11.32 | never released | 2026-06-09, after 0.11.33 was promoted |
| 2026-07-04 | 0.11.39 | stable | 2026-07-05 or 06, after 0.11.40 |
| 2026-08-04 or 05 | 0.12.4 | prerelease | 2026-09-03, after 0.12.8 was promoted |
| 2026-10-31 | 0.13.0 | prerelease | not until 0.13.1 was promoted on 2026-12-23, at the earliest |

July is a different cause. That version was stable, and 0.11.40 removed the word "Obsidian" from the description, which appears to be what brought it back.

Inactivity does not explain the drops. The plugin stayed listed through 44 days without a commit, from 2026-09-16 to 2026-10-30, and commits and prereleases in August did not bring it back. The history was sampled daily, so a drop shorter than a day could be missing from the table. Some short mismatches did not cause a drop, which suggests the directory checks periodically.

BRAT does not need the bump on `main`. It lists the repository's releases, reads `manifest.json` from the release's own files, and uses the tag when the two differ.

## Decision

**The default branch always names the version that is published as stable.** A version that is still being proven lives on its release branch and tag.

- `make release-*` branches `release/X.Y.Z` from `main`, commits the bump there, and runs the release workflow from that branch. The tag points at the bump commit, so the tagged source and the release files agree.
- `make promote` marks the release stable, then brings its version into `main` and deletes the release branch. It records the tag as merged and sets the version again on the current `main`, so later work on `main` and other open prereleases do not conflict with it. The release becomes stable before the push, so `main` never names a prerelease.
- The next version number counts from the newest release tag, because `main` no longer shows an unpromoted version.
- A daily check compares `main` with the stable release and confirms the plugin is in the directory's list. It fails visibly when either is wrong.

A release branch is temporary and holds one commit. ADR-300's decision against a long-lived community branch stands.

Reversibility: reversible. The scripts and workflow can go back in one change, and no published data depends on them.

## Consequences

### Positive

- A prerelease can stay in testing for as long as it needs without affecting the listing.
- The portal's branch scan can run on a tag whose manifest, package file and source all name the same version.
- A delisting from any cause shows up within about a day, instead of through a user's report.

### Negative

- A build from `main` reports the last stable version, even with newer work in it.
- Promotion now pushes a merge commit to `main` as well as editing the release.
- Between marking a release stable and pushing `main`, the two disagree. A failed push leaves them that way until promotion runs again, and the script says so.
- A release branch can hold only the version bump. A fix goes to `main` and into a new release.

### Neutral

- The check detects a bad version on `main` and does not prevent one. The pull request run turns red, but no rule requires it to pass before a merge.
- Prereleases that are never promoted leave their `release/X.Y.Z` branch behind and never appear in `versions.json` on `main`.
- GitHub disables scheduled workflows in a public repository after 60 days without activity, so the daily check also stops if the project goes quiet for that long.

## Alternatives Considered

- **A scheduled keep-alive commit or workflow.** Rejected: activity neither prevented the drops nor reversed them.
- **Promote every prerelease soon after cutting it.** Rejected: it relies on someone remembering, and it removes the testing time that prereleases exist for.
- **Keep the bump on `main` and hold back only `manifest.json`.** Rejected: the tagged source would then disagree with its own release files, and `package.json` and `manifest.json` would differ on `main` by design.
- **Publish stable releases directly.** Rejected in ADR-300, for the loss of testing before users update.

## References

- Obsidian developer documentation, "Submit your plugin": the directory reads `manifest.json` at the head of the default branch, and the release tag must match its version. https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin
- BRAT source, `githubUtils.ts` and `BetaPlugins.ts`: where a prerelease's version comes from. https://github.com/TfTHacker/obsidian42-brat
- GitHub issues #301 and #366: user reports of the August and October drops.
