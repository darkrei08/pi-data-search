# pi-data-search

Pi Data Search skill with a zero-dependency Node.js evidence helper.

`pi-data-search` is this project: skill, helper, tests, documentation, and the routing contract in `docs/routing-contract.md` live here. It does not include credentials, browser profiles, compose files, or data volumes; provider deployments run under operator configuration.

## Architecture

![pi-data-search architecture: research request, one route owner, search.mjs helper chain HTTP then Crawl4AI then opt-in Playwright, explicit Pi routes, bounded cited evidence JSON](docs/archify/pi-data-search.svg)

The helper's only automatic chain is HTTP → configured Crawl4AI → opt-in Playwright (deprecated in contract v1, compat only), once per provider. Firecrawl, BrowserOS, Scrapling, and Scrape_01 are explicit Pi routes, never helper fallbacks; Lightpanda is retired in contract v1 (reference only). *BrowserOS authenticated sessions require explicit human authorization.

## Install

Clone the repository and install the skill for Pi:

```bash
git clone https://github.com/darkrei08/pi-data-search.git
cd pi-data-search
ln -sfn "$PWD/skills/pi-data-search" ~/.pi/agent/skills/pi-data-search
```

Reload Pi after changing its skill configuration. The helper has no runtime dependencies. The package metadata also exposes it as `pi-data-search` when installed or linked with npm:

```bash
npm install
npm test
```

## Usage

Fetch a known public URL with bounded JSON evidence:

```bash
node skills/pi-data-search/bin/search.mjs \
  --url https://example.com \
  --max-results 10 --max-chars 12000 --json
```

Equivalent subcommand forms (same engine, same output): `read <url>` for `--url`, and `search <query>` for `--query`:

```bash
node skills/pi-data-search/bin/search.mjs search "pi-data-search github" --allow-hosted-keyless --json
node skills/pi-data-search/bin/search.mjs read https://example.com --json
```

Discovery (DonSeTch, companion stack) is blocked by default; `--allow-hosted-keyless` or `RESEARCH_ALLOW_HOSTED_KEYLESS=1` opts in explicitly. Without it, `--query`/`search` returns `status: failed` with `code: NO_SEARCH_PROVIDER`. The overall runtime deadline defaults to 120 s (`--deadline-ms`).

The helper returns `records`, `failures`, `truncated`, and `omitted`. Each record includes a canonical citation URL, title, provider, source type, retrieval time, freshness status, and bounded text.

For a known public URL, the helper attempts direct HTTP first. Configure the optional service fallbacks only when their endpoints are available:

| Variable | Default | Purpose |
| --- | --- | --- |
| `RESEARCH_HTTP_TIMEOUT_MS` | `10000` | Per-provider request timeout |
| `RESEARCH_MAX_BYTES` | `2000000` | Maximum response bytes before parsing |
| `RESEARCH_MAX_AGE_DAYS` | `30` | Freshness threshold |
| `CRAWL4AI_URL` | unset | Full Crawl4AI endpoint |
| `CRAWL4AI_API_TOKEN` | unset | Crawl4AI bearer token; never print or commit it |
| `PLAYWRIGHT_URL` | unset | Full Playwright scrape endpoint |
| `RESEARCH_ENABLE_PLAYWRIGHT` | unset | Must be `1` to enable the last fallback |

Firecrawl MCP, BrowserOS, and Lightpanda (retired, reference only) are Pi integrations documented in [`providers.md`](skills/pi-data-search/references/providers.md), not additional standalone services. BrowserOS authenticated use always requires explicit human authorization.

## Consumer surface (stable contract, PDS-17)

Two surfaces, one engine; output shapes are frozen by the test suite (`tests/operator-commands.test.mjs`, `tests/extension-contract.test.mjs`):

1. **Native Pi extension** (`"pi": { "extensions": ["./extensions/research.ts"] }` in `package.json`): registers `research_search`, `research_read`, `research_status` in Pi sessions. This is the workflow-consumer surface: a delegated `researcher` child receives them from the installed package when the call site names the three tools explicitly — child tool selection is opt-in by name. Exactly one copy may be configured per session: never add a project-local shim or an explicit local path next to the installed package, Pi fails the second copy's load.
2. **CLI bin** (`pi-data-search`, declared in `package.json` `bin`): `search <query> --json`, `read <url> --json`, `status|providers|doctor --json`. Install puts the bin on PATH:

```bash
npm install -g github:darkrei08/pi-data-search   # or npm i -g pi-data-search once published
pi-data-search status --json
```

Failure modes are typed, never empty-success: `status` (`complete|partial|failed|cancelled|budget_exhausted`) plus `code` (`NO_SEARCH_PROVIDER`, `PROVIDER_UNAVAILABLE`, `BAD_INPUT`, `CANCELLED`, `BUDGET_EXHAUSTED`, …). Invalid requests fail before any network call; URLs are http/https only; bounds: query ≤1000 chars, URL ≤4096 chars, defaults `--max-results 10 --max-chars 12000`, deadline 120 s (operator ceilings in `bin/budget.mjs` cap tool arguments).

Consumers must not guess paths: resolve the bin via PATH/npm, or load the package as a Pi extension. Repo-local fallback for development: `node skills/pi-data-search/bin/search.mjs …` from a clone.

## Skill behavior

Use the skill for source discovery, technical documentation, GitHub research, and evidence-based comparisons. Preserve citations, freshness classification, canonical URL and content deduplication, bounded context, provider fallback, credential-safe errors, and explicit unavailable-provider failures.

See [`docs/pi-data-search.md`](docs/pi-data-search.md) for the detailed workflow and [`docs/evidence-and-blockers.md`](docs/evidence-and-blockers.md) for pinned provenance and verification evidence.
