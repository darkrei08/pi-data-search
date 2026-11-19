# Evidence and blockers

## Provenance

- Initial standalone source: `darkrei08/data-research-stack@346faba`, the pinned commit named by the publication task.
- Current routing and local credential contract: `darkrei08/data-research-stack@bc5f836`, verified in the stack worktree.
- Optional Agent Reach behavior: `data-research-stack-agent-reach@e8f2c82`, which pins `Panniantong/Agent-Reach` `v1.6.1` from a GitHub release. This repository does not vendor, install, or require Agent Reach.
- Copied/adapted files: `skills/reusable-data-search/SKILL.md`, `skills/reusable-data-search/bin/search.mjs`, `skills/reusable-data-search/references/providers.md`, and `tests/reusable-data-search.test.mjs`.
- The [Data Research Stack](https://github.com/darkrei08/data-research-stack) owns service deployment and provider infrastructure. This repository owns the reusable skill, zero-dependency helper, tests, and standalone documentation.
- No stack services, credentials, browser profiles, compose files, volumes, or generated setup files were copied.

## Verified provider surfaces

The pinned source evidence records these allowed, non-overlapping surfaces:

- HTTP owns known public static pages and standard HTTP APIs through the requested `http(s)` URL.
- Firecrawl owns search, site crawl, scrape, parse, and Markdown through the configured Pi MCP bridge, using only tools returned by its live `tools/list`.
- Crawl4AI owns configured JavaScript-capable crawl and structured extraction through `CRAWL4AI_URL`, with bearer token from `CRAWL4AI_API_TOKEN`.
- Lightpanda owns lightweight JavaScript rendering through an existing CDP adapter such as Scrape_01; the skill does not hand-roll CDP.
- BrowserOS neo owns interactive or authenticated/stateful sessions only after explicit human authorization and with a dedicated profile.
- Playwright owns only remaining full-browser compatibility through `PLAYWRIGHT_URL`, enabled only with `RESEARCH_ENABLE_PLAYWRIGHT=1`.
- Scrapling owns resilient direct extraction against anti-bot or fingerprint protection through a configured direct MCP/UI surface; this repository does not invent a standalone endpoint.
- Scrape_01 owns durable dataset extraction, checkpoints, deduplication, and repair, not general or ad-hoc search.
- Agent Reach is an optional public-read capability owned by `data-research-stack`, not an installed skill or provider row. It is selected explicitly only after a primary public route reports an unsupported platform or missing body/subtitles.
- Authenticated/stateful social sources remain on BrowserOS after explicit human authorization and with a dedicated profile. Resumable references store only non-secret handles and bounded citations.

Only the zero-dependency helper performs automatic fallback: HTTP, then configured Crawl4AI, then opt-in Playwright, once each and in that order. Firecrawl, Lightpanda, BrowserOS, Scrapling, and Scrape_01 remain explicit Pi/MCP/CDP/dataset integration surfaces rather than duplicated helper attempts.

## Exact checks run

| Status | Exact command | Observed result |
| --- | --- | --- |
| PASS | `node --check skills/reusable-data-search/bin/search.mjs` | Exit 0; syntax valid. |
| PASS | `node --test tests/reusable-data-search.test.mjs` | Exit 0; 10 tests passed, 0 failed, including provider-matrix completeness, authorization gating, dedicated-profile/session handles, secret redaction/non-persistence, bounded deduplication, and unchanged public routes. |
| PASS | `npm test` | Exit 0; 10 tests passed, 0 failed. |
| PASS | `node skills/reusable-data-search/bin/search.mjs --url https://example.com --json` | Exit 0; HTTP record returned canonical citation, retrieval time, fresh status, and no failures. |
| PASS | `git diff --check` | Exit 0; no whitespace errors. |
| PASS | `npm pack --dry-run` | Package smoke completed with 9 intended files. |
| NOT APPLICABLE | `npm audit --audit-level=low` | Exited 1 with `ENOLOCK`; this package has no runtime dependencies or lockfile. |

The functional tests use loopback mocks and placeholder test tokens only; they assert provider-matrix completeness, non-overlapping automatic attempts, canonicalization, freshness, deduplication, bounded context, HTTP retrieval, Crawl4AI fallback, provider exhaustion, credential-safe output, Agent Reach authorization, dedicated-profile/session requirements, URL/title redaction, secret non-persistence, and bounded session citations.

## Security review

Focused review of the Agent Reach session-reference path:

- Authorization is denied unless `granted === true` and an authorization timestamp is present.
- A dedicated, non-default profile and an opaque session handle are mandatory; cookie-shaped and token-shaped handles are rejected.
- URLs are stripped of userinfo and sensitive query parameters; titles are bounded and redacted for common credential patterns.
- Only allowlisted provider names and citation metadata are serialized. Unknown input fields, page bodies, cookies, localStorage, refresh tokens, and credentials are ignored.
- Provider validation errors do not echo untrusted values, and invalid source URLs return a fixed message.
- Residual risk: redaction is pattern-based and cannot prove every arbitrary secret-shaped title is absent; live BrowserOS and Agent Reach sessions were not exercised here, so operators must still verify the dedicated profile and authorization boundary.

## Cross-stack contract evidence

- **PASS**: `data-research-stack@bc5f836`, `bash scripts/check-contracts.sh`; all local wrapper, keyless-route, and blank-template contract checks passed.
- **BLOCKED**: `data-research-stack@bc5f836`, `make config`; requires operator-set `CRAWL4AI_API_TOKEN`, `FIRECRAWL_POSTGRES_PASSWORD`, and `FIRECRAWL_BULL_AUTH_KEY` in the stack's ignored `.env`.
- **BLOCKED**: `data-research-stack@bc5f836`, `make smoke`; the configured Crawl4AI token and exact configured BrowserOS host port were unavailable during verification.
- These stack checks are evidence for the service-owning repository, not a claim that this standalone worktree starts or owns those services.

## Limitations and resolution

- **Crawl4AI is not configured by this repository.** A real Crawl4AI run requires both `CRAWL4AI_URL` and `CRAWL4AI_API_TOKEN`. Resolve it by configuring those values from the service-owning stack or another authorized deployment; never put the token in source, arguments, fixtures, citations, or output.
- **Scrape_01 smoke is stack-dependent.** Its smoke check requires the Scrape_01 worktree-local data directory. Resolve it by running the smoke check from the configured Data Research Stack worktree with that directory present; this standalone repository does not create or copy the dataset.
- **BrowserOS authenticated use remains explicit.** Resolve it only through an explicitly authorized BrowserOS session and dedicated profile. The skill never assumes login state or reuses another profile. Resumable references contain only non-secret handles and bounded citations, never cookies or page bodies.
- **Agent Reach is optional and not installed here.** Resolve it by enabling the stack-owned adapter with its `public-read` profile and pinned GitHub-release binary; never install from PyPI or invent a dependency. This repository does not vendor it.
- **Scrapling is not deployed here.** Its route is intentionally a configured direct MCP/UI extraction surface, not an invented fixed endpoint. Resolve it by wiring an authorized Scrapling integration and verifying its bounded output contract.
- **Live provider/cache measurements were not performed.** The required standalone checks use loopback fixtures and the public `example.com` HTTP route. Resolve this limitation by running the stack-owned provider health and cache measurements in an authorized service environment; do not treat this repository's local checks as service deployment evidence.
- **Stack-dependent checks are not run here.** No Crawl4AI, Firecrawl MCP, Lightpanda, BrowserOS, Playwright service, or Scrape_01 instance was started or measured in this standalone worktree.
