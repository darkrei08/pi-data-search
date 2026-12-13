# Evidence and blockers

## Provenance

- Project: [pi-data-search](https://github.com/darkrei08/pi-data-search) owns the skill, zero-dependency helper, tests, and documentation.
- Files: `skills/pi-data-search/SKILL.md`, `skills/pi-data-search/bin/search.mjs`, `skills/pi-data-search/references/providers.md`, and `tests/pi-data-search.test.mjs`.
- No credentials, browser profiles, compose files, volumes, or generated setup files are included; provider deployments run under operator configuration.
- Historical provenance (record only, no runtime dependency): initial standalone extraction source commit `346faba` (2026-10-27); routing and local credential-contract source commit `bc5f836` (2026-11-19), both from the companion repository's history at extraction time.

## Verified provider surfaces

The pinned source evidence records these allowed, non-overlapping surfaces:

- HTTP owns known public static pages and standard HTTP APIs through the requested `http(s)` URL.
- Firecrawl owns search, site crawl, scrape, parse, and Markdown through the configured Pi MCP bridge, using only tools returned by its live `tools/list`.
- Crawl4AI owns configured JavaScript-capable crawl and structured extraction through `CRAWL4AI_URL`, with bearer token from `CRAWL4AI_API_TOKEN`.
- Lightpanda is retired in contract v1 (reference only); it formerly owned lightweight JavaScript rendering through an existing CDP adapter such as Scrape_01; the skill does not hand-roll CDP.
- BrowserOS neo owns interactive or authenticated/stateful sessions only after explicit human authorization and with a dedicated profile.
- Playwright is deprecated in contract v1 (compat only) and owns only remaining full-browser compatibility through `PLAYWRIGHT_URL`, enabled only with `RESEARCH_ENABLE_PLAYWRIGHT=1`.
- Scrapling owns resilient direct extraction against anti-bot or fingerprint protection through a configured direct MCP/UI surface; this repository does not invent a standalone endpoint.
- Scrape_01 owns durable dataset extraction, checkpoints, deduplication, and repair, not general or ad-hoc search.

Only the zero-dependency helper performs automatic fallback: HTTP, then configured Crawl4AI, then opt-in Playwright, once each and in that order. Firecrawl, BrowserOS, Scrapling, and Scrape_01 remain explicit Pi/MCP/CDP/dataset integration surfaces rather than duplicated helper attempts (Lightpanda retired, reference only).

## Exact checks run

| Status | Exact command | Observed result |
| --- | --- | --- |
| PASS | `node --check skills/pi-data-search/bin/search.mjs` | Exit 0; syntax valid. |
| PASS | `node --test tests/pi-data-search.test.mjs` | Exit 0; 6 tests passed, 0 failed, including provider-matrix completeness and non-overlap assertions. |
| PASS | `node skills/pi-data-search/bin/search.mjs --url https://example.com --json` | Exit 0; HTTP record returned canonical citation, retrieval age and source freshness kept separate, and no failures. |
| PASS | `git diff --check` | Exit 0; no whitespace errors. |
| PASS | `npm pack --dry-run` | Package smoke completed; later constrained with `files` so repository scaffolding is excluded. |

The functional tests use loopback mocks and placeholder test tokens only; they assert provider-matrix completeness, non-overlapping automatic attempts, canonicalization, freshness, deduplication, bounded context, HTTP retrieval, Crawl4AI fallback, provider exhaustion, and credential-safe output.

## Limitations and resolution

- **Crawl4AI is not configured by this repository.** A real Crawl4AI run requires both `CRAWL4AI_URL` and `CRAWL4AI_API_TOKEN`. Resolve it by configuring those values from an authorized operator deployment; never put the token in source, arguments, fixtures, citations, or output.
- **Scrape_01 smoke is deployment-dependent.** Its smoke check requires the Scrape_01 worktree-local data directory. Resolve it by running the smoke check from the configured Scrape_01 deployment with that directory present; this repository does not create or copy the dataset.
- **BrowserOS authenticated use remains explicit.** Resolve it only through an explicitly authorized BrowserOS session and dedicated profile. The skill never assumes login state.
- **Scrapling is not deployed here.** Its route is intentionally a configured direct MCP/UI extraction surface, not an invented fixed endpoint. Resolve it by wiring an authorized Scrapling integration and verifying its bounded output contract.
- **Live provider/cache measurements were not performed.** The required checks use loopback fixtures and the public `example.com` HTTP route. Resolve this limitation by running provider health and cache measurements in an authorized deployment; do not treat this repository's local checks as deployment evidence.
- **Deployment-dependent checks are not run here.** No Crawl4AI, Firecrawl MCP, Lightpanda, BrowserOS, Playwright service, or Scrape_01 instance was started or measured in this worktree.
