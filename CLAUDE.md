# Claude Development Guidelines for Obsidian MCP Plugin

## Project Context

This is a hybrid Obsidian plugin that combines:
- **Local REST API functionality** (from coddingtonbear's plugin)
- **Semantic MCP operations** (from aaronsb/obsidian-semantic-mcp)
- **Direct Obsidian API integration** for enhanced performance

The critical architectural pattern is **preserving the ObsidianAPI abstraction layer** while replacing HTTP calls with direct Obsidian plugin API calls. This allows reuse of all existing MCP server logic while gaining performance benefits.

## Code Quality Guidelines

### SOLID Principles Application

- **Single Responsibility**: 
  - `ObsidianAPI` class handles only vault operations abstraction
  - `MCPServer` class handles only MCP protocol operations
  - `HTTPServer` class handles only REST endpoint management
  - Plugin main class handles only Obsidian plugin lifecycle

- **Open/Closed**: 
  - ObsidianAPI interface remains stable for extensions
  - MCP operations extensible through semantic router pattern
  - HTTP endpoints extensible without modifying core logic

- **Liskov Substitution**: 
  - New ObsidianAPI implementation must be drop-in replacement
  - All method signatures and return types must match exactly
  - Error handling behavior must be preserved

- **Interface Segregation**: 
  - Separate interfaces for vault operations, search operations, and workspace operations
  - MCP protocol separated from HTTP REST protocol
  - Plugin settings separated from server configuration

- **Dependency Inversion**: 
  - Depend on Obsidian Plugin API abstractions, not concrete implementations
  - MCP server depends on ObsidianAPI interface, not specific implementation
  - HTTP server depends on operation interfaces, not direct vault access

### Architecture Patterns

#### Critical Abstraction Layer
```typescript
// This interface MUST remain stable
interface IObsidianAPI {
  getFile(path: string): Promise<ObsidianFileResponse>;
  listFiles(directory?: string): Promise<string[]>;
  searchSimple(query: string): Promise<any[]>;
  // ... all existing methods preserved
}

// Implementation changes from HTTP to direct API
class ObsidianAPI implements IObsidianAPI {
  constructor(private app: App) {} // Direct plugin access
  
  async getFile(path: string): Promise<ObsidianFileResponse> {
    // Direct vault access instead of HTTP call
    const file = this.app.vault.getAbstractFileByPath(path);
    // ... implementation
  }
}
```

#### Performance-Critical Patterns
- **Caching Layer**: Implement intelligent caching for frequently accessed files
- **Lazy Loading**: Load heavy operations only when needed
- **Batch Operations**: Combine multiple vault operations where possible
- **Memory Management**: Proper cleanup of file handles and event listeners

#### Error Handling Patterns
```typescript
// Preserve exact error types and messages from HTTP implementation
class VaultError extends Error {
  constructor(message: string, public code: string, public status: number) {
    super(message);
  }
}

// Maintain compatibility with existing error handling
async getFile(path: string): Promise<ObsidianFileResponse> {
  try {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      throw new VaultError(`File not found: ${path}`, 'ENOENT', 404);
    }
    // ... rest of implementation
  } catch (error) {
    // Transform plugin errors to match HTTP API errors
    throw this.transformError(error);
  }
}
```

## Development Workflow

### BRAT Development Release Process

When developing with Obsidian BRAT (Beta Reviewer's Auto-update Tool) for plugin side-loading:

#### Development vs Release Workflow

**Development (no releases created):**
- Push commits to main freely - no automatic releases triggered
- Test locally with `npm run build`
- Iterate as needed without polluting release history

**`main` always carries the stable version (ADR-301).** Obsidian reads `manifest.json` at the head of `main` and drops the plugin from the in-app browser when that version is not the stable "Latest" release. This delisted us four times in 2026. Never commit a version bump to `main` by hand.

**Creating a release:**

```bash
make release-patch                                   # or release-minor, release-major
RELEASE_NOTES="Improved search" make release-patch   # with notes

make promote TAG=X.Y.Z   # once proven: stable for every user, then merged to main
```

- `make release-*` runs from an up-to-date `main`. It puts the bump on `release/X.Y.Z` and builds a prerelease from that branch. `main` does not change.
- `make promote` makes the release stable, merges its bump into `main` and deletes the release branch. If it stops partway, run it again.
- Commit nothing else to a release branch. `make promote` refuses one that holds more than the bump.
- If the build fails before there is a release, `make publish TAG=X.Y.Z` runs it again on the same commit. When the fix needs new code, land it on `main`, delete the branch with `git push origin --delete release/X.Y.Z`, and cut again. The workflow refuses to run from `main`.
- If a prerelease turns out to be bad, fix it on `main` and cut the next version. The bad one can stay unpromoted.

**Checking the listing:** `make listing` compares `main` with the stable release and looks for the plugin in Obsidian's list. The Listing watch workflow runs the same check daily.

#### Version Updates
- The scripts set the version everywhere: `package.json`, `manifest.json`, `mcpb/manifest.json`, `src/version.ts` and `versions.json`
- DO NOT edit the version in any of them manually

#### Tag Management
- Release workflow creates tags automatically (no 'v' prefix)
- If a tag already exists for that version, the release is skipped

#### BRAT User Experience
- Users install via: `aaronsb/obsidian-mcp-plugin` in BRAT
- BRAT checks GitHub releases for updates automatically  
- Version detection uses the release's tag and its own `manifest.json`, not the one on `main`
- Release assets (main.js, manifest.json, styles.css) are auto-generated by workflow

#### Version Naming Convention
- **All releases**: `X.Y.Z` (e.g., 0.4.4) - NO 'v' prefix and no letter suffix
- **Pre-releases**: All releases ship as prereleases by default (`make release-patch` etc.)
- **Promoting to stable**: When a release is bounded and proven, run `make promote TAG=X.Y.Z` to flip it from prerelease → stable, mark it as GitHub's "Latest" release, and bring its version to `main`. This is also what makes the `/releases/latest/download/<asset>` URL resolve — the MCPB download link in plugin Settings relies on it.
- **IMPORTANT**: Obsidian requires release tags WITHOUT 'v' prefix

### File Organization
```
src/
├── main.ts                 # Plugin entry point
├── obsidian-api.ts        # Direct API implementation (CRITICAL)
├── mcp-server.ts          # MCP protocol handling
├── http-server.ts         # REST API endpoints
├── semantic/              # Reused from obsidian-semantic-mcp
│   ├── router.ts         # Semantic operations router
│   └── operations/       # Individual operation implementations
├── types/                # TypeScript type definitions
└── utils/                # Shared utilities
```

### Testing Strategy
- **Unit Tests**: Each ObsidianAPI method tested against expected interface
- **Integration Tests**: Full MCP and REST workflows tested
- **Performance Tests**: Benchmarking against HTTP-based implementation
- **Compatibility Tests**: Existing client code works without changes

### Build Pipeline
```json
{
  "scripts": {
    "dev": "tsc --watch",
    "build": "tsc && node build-plugin.js",
    "test": "jest",
    "test:performance": "node performance-tests.js",
    "package": "npm run build && npm run test && node package-release.js"
  }
}
```

### Pre-Push Quality Checks

**ALWAYS run these commands before pushing to GitHub:**

```bash
# 1. Build the project to catch TypeScript errors
npm run build

# 2. Run linting to ensure code quality
npm run lint

# 3. Run tests to catch regressions
npm test

# 4. If all pass, commit and push
git add -A && git commit -m "..."
git push origin main
```

**Quick one-liner for all checks:**
```bash
npm run build && npm run lint && npm test && echo "✅ All checks passed!"
```

Note: Even for "simple" changes like updating descriptions or documentation, running these checks ensures no accidental syntax errors or regressions are introduced.

### Supply Chain — 7-Day Hold on Routine Upgrades (security fixes exempt)

npm supply-chain attacks have been ticking up — malicious package versions get published, ingested by automation, then discovered/yanked days later. To buy time for community discovery:

**Land routine upgrades only to versions published more than 7 days ago — but security fixes are exempt and land immediately.**

The exemption exists because the hold otherwise fights our own freshness goal: it delays exactly the vuln patches that Obsidian's plugin review (and `npm audit`) flag, leaving us knowingly exposed to a *named, real* CVE to guard against a *hypothetical* malicious republish. For a security fix the known exposure wins.

Practical application:
- **Security fix → land it now.** If a dependabot/manual upgrade resolves a flagged vulnerability (dependabot security PR, `npm audit` advisory, or an Obsidian-review dependency warning), merge as soon as it's green regardless of version age.
- **Routine bump → 7-day hold.** For non-security version bumps, check the PR's open date. If it's ≥7 days old, proceed; if younger, hold (don't close — it ages into eligibility on its own).
- The same split applies to manual `npm install` / `npm update`: security fixes immediately, routine pins to versions older than 7 days.

Re-run `npm audit` after each merge batch to see what residual exposure remains.

#### The hold covers what ships. Analysis tooling is exempt.

The hold protects **users** from a malicious version reaching them through
`main.js`. Linters, formatters, type-checkers and test tooling never get bundled,
so holding them back protects nobody and costs something real: our lint drifts
from the portal's, and findings then arrive *after* a release is cut instead of
before. Hold anything that ships. Land analysis tooling as soon as it's green.

Two honest caveats. This is not zero-risk — an ESLint plugin executes on the
maintainer's machine during `npm run lint`, so the exposure moves from users to
the developer rather than disappearing.

Second, the mitigating control is weaker than it looks. Install scripts are
blocked pending approval (`npm install-scripts ls` shows what is waiting), but
that is **npm 12+ default behaviour, not something this repo enforces** — there is
no `.npmrc` or `package.json` setting pinning it. On an older npm a new dev
dependency's `postinstall` runs freely. So the exemption rests on the toolchain
the installer happens to be using. Approve install scripts one package at a time
and never with `--all`; if this needs to be guaranteed rather than assumed, that
means enforcing it in the repo, which is not done today.

Anything with a runtime import path — including a dev dependency that ends up
bundled — is "what ships" and keeps the hold.

## Plugin-Specific Guidelines

### Obsidian Plugin Lifecycle
```typescript
export default class ObsidianMCPPlugin extends Plugin {
  private obsidianAPI: ObsidianAPI;
  private mcpServer: MCPServer;
  private httpServer: HTTPServer;

  async onload() {
    // 1. Initialize API abstraction layer FIRST
    this.obsidianAPI = new ObsidianAPI(this.app);
    
    // 2. Initialize servers with API dependency
    this.mcpServer = new MCPServer(this.obsidianAPI);
    this.httpServer = new HTTPServer(this.obsidianAPI);
    
    // 3. Start servers
    await this.startServers();
    
    // 4. Register UI components
    this.addSettingTab(new MCPSettingTab(this.app, this));
  }

  async onunload() {
    // Clean shutdown in reverse order
    await this.stopServers();
    this.obsidianAPI.cleanup();
  }
}
```

### Performance Monitoring
```typescript
// Add performance tracking for optimization
class PerformanceTracker {
  static async measure<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const start = performance.now();
    const result = await operation();
    const duration = performance.now() - start;
    console.log(`${name}: ${duration.toFixed(2)}ms`);
    return result;
  }
}

// Usage in ObsidianAPI methods
async getFile(path: string): Promise<ObsidianFileResponse> {
  return PerformanceTracker.measure(`getFile:${path}`, async () => {
    // ... implementation
  });
}
```

### Settings Management
```typescript
interface MCPPluginSettings {
  httpEnabled: boolean;
  httpPort: number;
  httpsPort: number;
  enableSSL: boolean;
  debugLogging: boolean;
  performanceMetrics: boolean;
}

const DEFAULT_SETTINGS: MCPPluginSettings = {
  httpEnabled: true,
  httpPort: 27123,
  httpsPort: 27124,
  enableSSL: true,
  debugLogging: false,
  performanceMetrics: false
};
```

## Migration Guidelines

### From HTTP-based Setup
1. **Configuration Migration**: Automatically detect and import REST API plugin settings
2. **Port Compatibility**: Default to same ports as REST API plugin
3. **Feature Parity**: All existing functionality must work identically
4. **Performance Communication**: Clearly communicate performance improvements

### Backward Compatibility Requirements
- **API Responses**: Identical JSON structure and field names
- **Error Codes**: Same HTTP status codes and error messages  
- **Authentication**: Support existing API key mechanisms
- **Headers**: Preserve expected request/response headers

## Documentation Standards

### Code Documentation
```typescript
/**
 * Enhanced file retrieval with direct vault access
 * 
 * @param path - File path relative to vault root
 * @returns Promise resolving to file content and metadata
 * @throws VaultError when file not found or access denied
 * 
 * Performance: ~1-5ms (vs ~50-100ms HTTP implementation)
 * Compatibility: 100% compatible with HTTP API response format
 */
async getFile(path: string): Promise<ObsidianFileResponse> {
  // Implementation...
}
```

### API Documentation
- Maintain compatibility documentation showing HTTP vs Direct API equivalence
- Performance benchmarks for each operation
- Migration examples for common use cases
- Troubleshooting guide for plugin-specific issues

## Success Metrics

### Performance Targets
- **File Operations**: <10ms (vs ~50-100ms HTTP)
- **Search Operations**: <50ms (vs ~100-300ms HTTP)  
- **Directory Listing**: <5ms (vs ~30-60ms HTTP)
- **Memory Usage**: Stable, no leaks during extended operation

### Quality Targets
- **API Compatibility**: 100% backward compatible
- **Test Coverage**: >90% code coverage
- **Error Handling**: Graceful degradation for all failure modes
- **Documentation**: Complete user and developer documentation

### Community Targets
- **BRAT Testing**: 100+ beta installations
- **Feedback Integration**: Active response to community feedback
- **Migration Success**: Smooth transition for existing users
- **Plugin Directory**: Successful submission and approval

## Obsidian Community Plugin Distribution

> **Status:** The plugin is **live in the community directory** as of
> 2026-05-16 (in submittal since 2025-07-04). It is a *maintained, shipped*
> plugin now — not a submission in progress.
>
> **Historical note:** Obsidian previously required a pull request against the
> `obsidianmd/obsidian-releases` repo (editing `community-plugins.json`) plus a
> manual "keep the PR alive" refresh dance. **That process is defunct.**
> Obsidian moved submission and maintenance to the community developer portal
> (community.obsidian.md). Do not recreate the `obsidian-releases` fork
> workflow — there is no PR to maintain anymore.

### Architecture: portal is the source of truth, `community-plugins.json` is a mirror

The developer portal (community.obsidian.md) is now authoritative. A bot
**mirrors** approved plugins from the portal into
`obsidianmd/obsidian-releases/community-plugins.json` (commits titled
`chore: Mirror community plugins and themes`). The desktop app's **in-app
community browser still reads that mirror**, not the portal directly.

Consequence: after a plugin is approved/updated on the portal, there is a
**propagation lag** before it appears in the in-app browser search — the
mirror bot has to run, then the app refreshes its cached list (a restart
helps *only after* the mirror includes you). This is normal, not a bug. The
portal page and its "Add to Obsidian" deep link work immediately. If still
absent from the mirror after ~24h / many mirror commits, that's a real
pipeline miss worth raising with Obsidian — not a repo-side fix.

`make promote` now auto-updates **real users**, not just BRAT testers. The
prerelease → BRAT → promote loop is the safety rail, not ceremony.

### How distribution works now

The portal scans this repo's **GitHub Releases**. For the plugin to be
scanned and distributed:

- There must be a **stable (non-prerelease) "Latest" release** whose tag
  exactly matches the `version` field in `manifest.json`.
- Release tags use **no `v` prefix** — `0.11.21`, not `v0.11.21`. The release
  workflow already produces the correct format.
- `versions.json` must contain a `"<version>": "<minAppVersion>"` entry
  matching `manifest.json` (`make release-*` maintains this).
- Releases ship as **prereleases by default**, and a prerelease is invisible
  to the portal. Run `make promote` to flip the proven release to
  stable + "Latest". This is the step that makes the directory (and the MCPB
  `releases/latest/download/...` link) pick up the new version.

### Validating before publishing

The developer portal offers a **"preview a branch scan"** that accepts a
branch, tag, or commit SHA — use it to confirm a release candidate passes
Obsidian's checks *before* running `make promote`. Treat it as a
validation/dry-run tool: end-user installs and updates still come from the
matching stable release tag's assets, not from a scanned branch.

### Where the listing text comes from

- **Short description** — repo-driven. Single source of truth is
  `package.json`; `sync-version.mjs` propagates it to `manifest.json`; use
  `make set-description DESC='...'` (never hand-edit the JSON). The portal's
  one-liner refreshes on the next scan after release.
- **Long "About"** — **repo-extracted from the README on scan.** Verified on
  the 0.11.39 portal scan (2026-07-04): the About rendered the README's
  top-of-file content — from the "Available in the directory" line through the
  "New to MCP?" aside — verbatim. This **supersedes** the earlier belief that
  the About was portal-only and decoupled from the repo: editing the README
  opening **does** change the About on the next scan. Consequence: the README
  opening now doubles as the directory About, so author it to read well in
  *both* places — README-only chrome (the "Available in the directory"
  self-link, which is circular on the portal; "Quick Start is three steps",
  which points at a section the About doesn't render) reads awkwardly there.
  (Historical note: Obsidian *did* seed a decoupled portal-side About during
  the community.obsidian.md migration; at some point the portal switched to
  extracting from the README. Trust a fresh scan over this doc if they diverge
  again.)

### Reading the scorecard as free signal — `make scorecard`

The public plugin page (`community.obsidian.md/plugins/semantic-vault-mcp`)
renders an automated **Health** grade and **Review** scan — deterministic
static analysis, not an LLM. It is free signal we can pull without logging in:

```
make scorecard          # prose + freshness delta, for reading
node scripts/scorecard.mjs --json   # one JSON line, for diffing across releases
```

Key facts about this tool:

- **Freshness is not guaranteed.** A *fresh* scan is only triggered from the
  authenticated developer portal. The public page reflects the last release
  Obsidian scanned, so the script reports a `freshness` delta (portal version
  vs `manifest.json`). `STALE` means a logged-in re-scan is still needed.
- **Drift guard.** The findings come from Obsidian's Next.js RSC payload, so
  the parser is coupled to their internal serialization. If the page
  structure changes, the script exits **non-zero with a `SCRAPER DRIFT`
  banner** — that means review `scripts/scorecard.mjs`, *not* that the
  scorecard is clean. The scorecard body itself never gates anything.

### Known accepted review findings

The full submit review passed (0.11.23). Not every finding is a defect —
several are deliberate trade-offs or false positives. Do **not** "fix" these
by reverting the decision behind them; they were analysed and accepted:

- **`.mcpb` additional files** (Releases, Recommendation) — expected. Per
  **ADR-102**, releases intentionally ship the `.mcpb` bundles so
  `releases/latest/download/obsidian-mcp.mcpb` (the plugin Settings download)
  resolves. Clearing it would break ADR-102. Confirmed non-gating.
- **Direct filesystem access** (Behavior, Warning) — `fs` is used in
  `path-validator.ts` (boundary enforcement via `realpathSync` — itself a
  security control) and `certificate-manager.ts` (self-signed TLS certs).
  Load-bearing; cannot remove without dropping HTTPS.
- **Vault enumeration** (Behavior, Recommendation) — `vault.getFiles` etc.
  is the plugin's core purpose (semantic search / graph). By design.
- **Clipboard access** (Behavior, Recommendation) — write-only,
  user-initiated (copy API key / copy buttons). Benign.
- **README "unfilled placeholder text"** (Warning) — **false positive**.
  No real placeholders exist; the heuristic trips on legitimate markdown
  badge/link labels (`[BRAT]`, `[MIT]`, …). Mangling valid markdown to
  appease it is the wrong action — leave it.
- **"… scan not available" disclosures** — neutral. Where Obsidian's
  malware/obfuscation scanners do not run, that is not a failure. The
  **dependency** scan *does* run, so treat a regression there as real, not a
  disclosure.

  The portal scan and local `npm audit` **can diverge**, and the local audit is
  the leading indicator — it sees advisories published since the last portal
  scan. Re-run `npm audit` before reading a portal result as current.

### Reading `npm audit` — procedure, not a headline

The bare vulnerability count conflates two things with very different
consequences for a plugin that ships a bundle: what reaches users, and what only
runs on the maintainer's build machine. Judge them separately, in this order.

1. **`npm audit --omit=dev` is the number that gates a release.** Anything it
   reports reaches users through `main.js`. Non-zero means fix now — per the
   supply-chain rule above, security fixes are exempt from the 7-day hold.
2. **If that is zero, the bare count is not a release problem.** Confirm the
   remainder is dev-only rather than assuming it: `npm ls <pkg> --omit=dev`
   shows whether a package is in the production tree at all, and a production
   copy can sit *outside* an advisory's range while an older nested copy inside
   the toolchain sits within it. Note the count can be much larger than the
   number of distinct advisories — one issue in a widely-shared transitive
   package fans out across every dependent, so read the advisory IDs, not the
   total.
3. **Do not run `npm audit fix --force` to clear a dev-only finding.** It moves
   dev dependencies across majors. Breaking the toolchain that verifies the
   security work is a worse trade than carrying a vulnerability reachable only
   by our own build processing adversarial input. Plain `npm audit fix`
   (lockfile-only, no `package.json` change) is the tool for this job.
4. **Record the split in the release notes** when the two numbers differ, so the
   next reader is not startled by a large count that represents no user
   exposure.

**Do not chase the headline count to zero** — the same trap as the
`new Function` scorecard finding below. Zero on `--omit=dev` is the goal; the
bare count is context.

**Dynamic code execution** — the Bases-evaluator `new Function` (the
exploitable vector: arbitrary JS from a synced/shared `.base`) is **removed**
per **ADR-201**, implemented in #180 (PR #185 corpus/baseline, PR #186
expression-eval swap). The evaluator now parses with `expression-eval` (jsep
grammar, no globals), and `restrict()` in `expression-evaluator.ts` limits the
parsed expression first: calls only to listed names, computed keys checked once
as plain values. A denylist of member names alone was not enough; it was
bypassed until that change. A differential corpus proves behavioural parity.

Caveat for future scans: `grep "new Function" main.js` is **not** zero by
design. The residual occurrences are transitive-dependency codegen — ajv
@6.14.0 schema-validator compilation + a library deprecation shim — a
different, library-internal class **not reachable from vault content**. They
were already in 0.11.25's bundle, the release that passed full review with
only the fs Warning, so they were non-gating then. The "Dynamic Code
Execution" Recommendation was attributed to the Bases path specifically;
this clears that path.

**Settled at 0.11.42:** the re-scan *does* still raise the "Dynamic Code
Execution" Recommendation, and it is the transitive class — verified at scan
time: `src/` contains **zero** `new Function`/`eval` (the only match is a
comment in `expression-evaluator.ts` saying it avoids them), while `main.js`
has exactly 3, all library-internal (1× `depd` deprecation shim, 2× ajv's
`makeValidate` compiler). The heuristic greps the bundle, not the reachable
call graph, so ADR-201 cannot make it go away. It is a Recommendation, never
an Error — **do not chase it to zero**; the closed Bases vector is what
mattered and it stays closed.

Actionable findings became issues/PRs: #163/#164/#170 (SSL + attestation,
shipped), #171/#173 (build-dep + CSS, shipped), #174 (js-yaml, shipped),
#180 (sandboxed Bases evaluator, PR #185/#186), #176 (this doc). Scorecard
CI-gate idea: #165.

### Passing the source-code review — fix, never suppress

The portal's **Source code** check *forbids disabling* a specific set of lint
rules. An inline `eslint-disable` for **`@typescript-eslint/no-deprecated`**,
**`obsidianmd/prefer-window-timers`**, or **`obsidianmd/no-global-this`** is
itself a **gating Error** ("Disabling 'X' is not allowed"). It also errors on
any directive comment with no inline description ("Unexpected undescribed
directive comment"). So the reflex "just `eslint-disable` it" *fails* the
review — louder than the warning it was hiding. **Fix the code or use a
non-deprecated path; never suppress these.**

Nuance: our *local* eslint config disabling a rule for a whole file surfaces
as a non-gating **Warning** in the review (tolerated). It's the inline
**directive comment** that's banned. And the review is **fail-fast** — it halts
at the first Error, so clearing one can reveal the next.

Patterns that worked (the 0.11.32 → 0.11.33 cleanup):

- **`PluginSettingTab.display()` deprecated (1.13.0)** → superseded. Since
  0.12.7 `minAppVersion` is 1.13.0 and the tab is declarative: every setting
  is a `control` item in `getSettingDefinitions()`, custom blocks are named
  `render` items, side effects live in a `setControlValue` override, and
  re-renders call `update()` (#224). `display()` no longer exists in source.
- **`ButtonComponent.setWarning()` deprecated** → `setDestructive()` (1.13.0),
  now that `minAppVersion` allows it (#224; the interim `setClass('mod-warning')`
  workaround from #229 is gone).
- **Global `setTimeout`/`setInterval` and `globalThis`** → `window.*` /
  `window.console`, and alias `window` → `globalThis` in `tests/setup.ts` so the
  node test env resolves them (#227).
- **Low-level `Server` deprecated; `McpServer.registerTool` wants Zod** →
  construct `McpServer` (non-deprecated) and register our raw JSON-Schema
  handlers on its `.server` accessor (a non-deprecated property); the `Server`
  symbol then never appears in source (#230). Verified `McpServer` registers its
  own tool handlers *lazily* (only via `registerTool`, which we never call), so
  it can't shadow ours — no empty-`tools/list` regression (cf. #221).

Allowed: a *described* disable of a non-forbidden rule (e.g.
`no-require-imports`, `no-control-regex` with `-- reason`) passes review — the
ban is that specific rule set, not all directives. `minAppVersion` is 1.13.0
(#224), so the 1.13.0 APIs are available outright; `obsidianmd/no-unsupported-api`
reads that field from `manifest.json`, and `make release-*` copies it into
`versions.json`.

### Keep `eslint-plugin-obsidianmd` current, or local lint lies

The portal's source-code review runs its own copy of this plugin. When ours lags,
`npm run lint` passes while the portal reports warnings we cannot reproduce —
findings then arrive *after* a release is already cut. A rule can even be present
in our installed `dist/` and still never fire, because it isn't wired into the
`recommended` config yet in that version; the file existing proves nothing.

Before a release scan, confirm parity:

```
node -e "console.log(require('eslint-plugin-obsidianmd/package.json').version)"
npm view eslint-plugin-obsidianmd version
```

If they differ, upgrade and re-lint before scanning. A new minor of this plugin
usually means new rules, and it is cheaper to see them locally than to read them
off a scorecard. Treat a warning that only the portal can see as a tooling gap,
not as a portal quirk. This upgrade does not wait on the 7-day hold — see the
analysis-tooling exemption in the supply-chain section above.

**Do not satisfy a rule by faking the implementation.** The
`prefer-setting-definitions` warning can be silenced with a
`getSettingDefinitions()` that declares a few settings, which would leave users a
settings search that finds some and silently misses the rest. That is worse than
the warning, and the same failure mode as suppressing a rule: the check goes
green while the real problem grows. Either implement it fully or leave the
warning and track the work.

## Important Notes

- **Critical Path**: The ObsidianAPI abstraction layer is the cornerstone of this architecture
- **Performance Focus**: Every operation should demonstrate measurable improvement
- **Compatibility First**: When in doubt, maintain compatibility over new features
- **Plugin Ecosystem**: Consider integration opportunities with other Obsidian plugins
- **Community Feedback**: BRAT testing phase is crucial for identifying issues

---

*This plugin represents the evolution of Obsidian AI integration. Maintain the highest standards as we build the definitive solution for AI-Obsidian connectivity.*