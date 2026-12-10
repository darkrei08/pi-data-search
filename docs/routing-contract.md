# Routing contract

Contract version: 1.0.0
Verified: 2026-12-10 against pi-data-search `dev@2001f89` and data-research-stack remote `dev@b6c9744` (the companion checkout also carries five unrelated local `access`/ssh commits on top; they were inspected and left untouched).

This document is the single authoritative routing contract shared by both repositories. The standalone repository must keep working without Docker and without a data-research-stack checkout; the stack must keep owning deployment. Neither repository gains a runtime dependency on the other.

## Ownership

| Concern | Owner |
| --- | --- |
| Research intent, need classification, route selection policy | pi-data-search (skill) |
| Research budgets (attempts, time, bytes, output size) | pi-data-search (contract, helper defaults) |
| Evidence schema, normalization, deduplication, citations, freshness | pi-data-search |
| Provider attempt accounting | pi-data-search schema; each runner records its own attempts |
| Deployment, endpoints, credentials, browser profiles, volumes | data-research-stack |
| Service-specific adapters (DonSeTch MCP, Crawl4AI `/md`, Firecrawl, Obscura, AnyDoc, Bladebro, Scrapling, BrowserOS neo, Agent Reach, Scrape_01) | data-research-stack |
| Health/smoke checks and operational benchmarks | data-research-stack |

## Route graph

Stack public read (`runEscalatingRead` in `scripts/research-providers.mjs`), cheapest correct path first, one owner per need:

1. Document URL (extension in the AnyDoc set) -> AnyDoc conversion first. A binary document never falls through to a generic browser route; when conversion needs OCR that is unavailable the result is an explicit unsupported/OCR-needed outcome, not a guess.
2. Plain HTTP fetch.
3. DonSeTch `web_fetch` (verdict required: `content_ok` true, `content_complete` not false, minimum chars; incomplete means escalate, never present partial as complete).
4. Crawl4AI `/md` (bounded string/object Markdown extraction).
5. Obscura (skipped for document URLs).
6. Bladebro public extract only when the caller reports `public_page_unavailable`; without that signal there is no browser escalation, because a login wall is not a miss.

Stack search: DonSeTch `web_search`, then Agent Reach for its channels.
Interactive or authenticated need: `selectResearchProvider` hands off to BrowserOS neo over MCP only with explicit authorization; it never creates credentials and never assumes a login.

Standalone helper route (`skills/pi-data-search/bin/search.mjs`), for installs without the stack:

1. HTTP
2. Configured Crawl4AI (`/crawl`)
3. Playwright (opt-in) - DEPRECATED in contract v1: the stack Playwright service was retired (architecture decision pt. 1, WF-08) and the replacement routes are Crawl4AI/Obscura. The opt-in fallback stays until contract v2 so existing standalone installs keep working; new installs should not depend on it.

Gaps recorded in v1 (follow-ups, not silent divergences):

- The standalone helper has no DonSeTch adapter and uses Crawl4AI `/crawl` where the stack uses `/md`.
- Lightpanda is retired in the stack (replaced by Obscura); the standalone matrix keeps it as an explicit-only CDP reference row and the helper does not implement it.

## Stop rules (both repositories)

- Gated statuses `401`, `403`, `407`, `429` stop the chain. They are access decisions, not provider outages, and never authorize a browser bypass.
- A login wall or challenge page returned with HTTP 200 is a gate: it stops escalation the same way.
- A rate-limit response does not authorize bypass by any route.
- Unsafe destinations (non-http(s), embedded credentials, non-public addresses) stop before any request.
- Provider errors, empty results, mismatched source URLs and unsupported formats are failures, never evidence.

## Security parity matrix

| Control | Standalone helper | Data Research Stack seam | Status |
| --- | --- | --- | --- |
| Public destination validation | All helper-owned requests; every DNS answer checked | Bladebro preflight only | GAP: plain/DonSeTch/Crawl4AI paths in `runEscalatingRead` do not validate the target destination (follow-up T06.2-DRS1) |
| Pinned DNS (no TOCTOU) | `node:http(s)` lookup pinned to validated addresses, Host/SNI/cert tied to hostname | Bladebro preflight pins; plain `fetch` does not | GAP (T06.2-DRS1) |
| Redirects | Per-hop revalidation, 5 hops, no https downgrade, provider endpoints same-origin only | Bladebro resolves per hop; other paths use fetch/provider defaults | GAP (follow-up) |
| Gated/challenge stop | Yes (`GATED_DESTINATION`, `CHALLENGE_PAGE`) | Gated statuses stop; challenge/login classification is provider-dependent | PARTIAL (follow-up T06.5) |
| Response size bound | 2 MB default per response | No explicit bound on plain/Crawl4AI `response.text()` reads | GAP (T06.2-DRS2) |
| Time bounds | Per-request deadline (default 10 s) covering DNS + body; DNS capped at 2 s | Per-call timeouts (15 s seam default, 10 s Bladebro preflight, 120 s AnyDoc) | Present both; no shared overall budget yet (T08) |
| Credential-safe failures | Stable codes, sanitized descriptions, no upstream bodies/userinfo in attempts | Attempts record adapter `error.message` values | GAP: DRS attempt messages are not sanitized the same way (follow-up) |
| Citation masking | Sensitive query values masked, userinfo stripped, identity otherwise preserved | Stack publishes bounded items; no equivalent masking in the seam | GAP (follow-up) |

Residual boundary, both repositories: when a provider (DonSeTch engine, Crawl4AI browser, Obscura, the Bladebro binary after preflight, BrowserOS) resolves and fetches a hostname itself, that provider's resolution is outside the helper's pinning. Pinned DNS protects only connections the caller makes directly.

## Evidence schema v1

Helper output (JSON): `records[]`, `failures[]`, `truncated`, `omitted`.

Record fields: `url`, `title`, `text`, `provider`, `providers[]`, `sourceType`, `retrievedAt`, `freshness {status, ageDays}`, `retrieval {at, ageDays}`, `citation {url, title, retrievedAt}`, `attempts[]` (failed attempts before the answering provider; empty for a first-attempt success), `duplicateUrls[]` (aliases that resolve to this record).

Rules:

- `freshness` describes the source publication/update date only. `retrieval` is separate: a recent retrieval never makes a source look recently published.
- `truncated` means text was clipped to fit the output budget; `omitted` counts records not returned. They are independent.
- Changes are additive within v1. Removing or renaming a field requires a new contract major version.

## Budgets (defaults)

| Budget | Standalone | Stack seam |
| --- | --- | --- |
| Per-request timeout | 10 s (`RESEARCH_HTTP_TIMEOUT_MS`) | 15 s seam default |
| DNS timeout | 2 s | 2 s (Bladebro preflight) |
| Response bytes | 2,000,000 (`RESEARCH_MAX_BYTES`) | unbounded today (gap above) |
| Redirect hops | 5 | 5 (Bladebro) |
| Accept threshold | structural classification; no fixed char gate | `minChars` 200 plus DonSeTch verdicts |
| Output | 20 records / 12,000 chars (`--max-results`, `--max-chars`) | adapter-bounded items |

## Drift detection

In-repository (automated, `tests/routing-contract.test.mjs`):

- Provider attempt order in `search.mjs` must match this contract.
- Stop codes must stay present in code.
- This contract version and the evidence schema fields must stay present in the docs the skill loads.

Cross-repository (manual procedure until both sides publish stable refs):

1. Pin the data-research-stack SHA under review (never a dirty tree).
2. Re-run the inventory: `runEscalatingRead` order, gated set, document extensions, DonSeTch verdict fields, Bladebro preflight.
3. Compare against the route graph and parity matrix above; any difference updates this contract version or opens a follow-up ticket before code changes land on either side.

Follow-up tickets recorded by v1.0.0: T06.2-DRS1 (destination validation + pinned transport for the DRS plain/DonSeTch/Crawl4AI paths), T06.2-DRS2 (response size bounds and attempt-message sanitization in DRS adapters), T06.3-DonSeTch (decide a standalone DonSeTch adapter or explicitly keep the gap), T06.5 (provider-agnostic login/challenge classification in the stack seam), T08 (shared overall time/attempt budget).
