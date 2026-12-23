.PHONY: help build dev test coverage coverage-map coverage-gate lint lint-fix check clean install \
       release-patch release-minor release-major release publish promote listing sync-version mcpb scorecard set-description

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-15s\033[0m %s\n", $$1, $$2}'

# --- Development ---

install: ## Install dependencies
	npm install

dev: ## Start dev mode (watch + rebuild)
	npm run dev

build: ## Build plugin (typecheck + bundle)
	npm run build

# --- Quality ---

lint: ## Run ESLint
	npm run lint

lint-fix: ## Run ESLint with auto-fix
	npm run lint:fix

test: ## Run test suite
	npm test

coverage: ## Run tests with coverage + print the per-file map (html report in coverage/)
	npm run test:coverage
	@node scripts/coverage-map.mjs

coverage-map: ## Print the per-file coverage map from the last run (no re-run)
	@node scripts/coverage-map.mjs

coverage-gate: ## Enforce the coverage floors in jest.config.js (exit 1 on backslide)
	npm run test:coverage

check: build lint coverage-gate ## Run all quality gates (build + lint + tests + coverage floors)

# --- Release ---
# main always carries the stable version. release-* puts the bump on release/X.Y.Z
# and builds a prerelease from it; promote makes it stable, then merges it to main.

release-patch: check ## Cut a patch prerelease (0.0.x) from main
	@node scripts/release.mjs cut patch

release-minor: check ## Cut a minor prerelease (0.x.0) from main
	@node scripts/release.mjs cut minor

release-major: check ## Cut a major prerelease (x.0.0) from main
	@node scripts/release.mjs cut major

publish: ## Re-run the release workflow for a release branch. Usage: make publish TAG=X.Y.Z
	@test -n "$(TAG)" || { echo "Usage: make publish TAG=X.Y.Z"; exit 1; }
	gh workflow run release.yml --ref "release/$(TAG)" --raw-field release_notes="$${RELEASE_NOTES:-}"

promote: ## Make a prerelease stable+Latest and merge its version to main (newest by default, or TAG=X.Y.Z)
	@node scripts/release.mjs promote $(TAG)

listing: ## Check that the plugin is still in Obsidian's community plugin list
	@git fetch --quiet origin main && git show origin/main:manifest.json | node scripts/listing-watch.mjs --stdin

# --- Utility ---

clean: ## Remove build artifacts
	rm -rf main.js main.js.map dist/ obsidian-mcp-*.mcpb obsidian-mcp.mcpb

sync-version: ## Sync version + description from package.json to manifest.json, mcpb, version.ts
	node sync-version.mjs

mcpb: ## Build MCPB bundle (obsidian-mcp-<version>.mcpb) for Claude Desktop
	node scripts/build-mcpb.mjs

scorecard: ## Pull the Obsidian community portal scorecard + freshness delta (free post-release signal)
	@node scripts/scorecard.mjs

scorecard-gate: ## Diff the live scorecard vs the committed baseline (exit 1 = regression, 3 = drift)
	@node scripts/scorecard-gate.mjs

scorecard-baseline: ## DELIBERATELY re-snapshot scorecard-baseline.json (only after an ACCEPTED change; commit it)
	@node scripts/scorecard-baseline.mjs

set-description: ## Set plugin description (SoT: package.json) + sync. Usage: make set-description DESC='...'
	@node scripts/set-description.mjs "$(DESC)"
	@node sync-version.mjs
