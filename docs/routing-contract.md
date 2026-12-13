# Routing contract

Contract version: 1.1.0
Verified: 2026-12-10 against pi-data-search `dev@2001f89` and data-research-stack remote `dev@b6c9744` (the companion checkout also carries five unrelated local `access`/ssh commits on top; they were inspected and left untouched).

This document is the single authoritative routing contract shared by both repositories. It distinguishes the contract norm (what both implementations must satisfy) from current data-research-stack behavior, where they differ. The standalone repository must keep working without Docker and without a data-research-stack checkout; the stack must keep owning deployment. Neither repository gains a runtime dependency on the other.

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

Stack public read (`runEscalatingRead` in `scripts/research-providers.mjs` at `b6c9744`), cheapest correct path first, one owner per need. Steps 1-6 are the current implementation; the norm notes mark where current behavior diverges from this contract.

1. Document URL (extension in the AnyDoc set: `.doc .docx .xls .xlsx .ppt .pptx .odt .ods .odp .rtf .epub .pdf`) -> AnyDoc conversion is attempted first. Current behavior: a failed conversion, including a `NEEDS_OCR` verdict, is recorded and the seam falls through to plain HTTP, DonSeTch and Crawl4AI (Obscura is skipped for document URLs; Bladebro has no document guard). Norm: a binary document must not trigger generic browser fallback, and OCR-dependent extraction must end in an explicit unsupported/OCR-needed outcome (follow-up T06.4-DRS).
2. Plain HTTP fetch. Current behavior: answers when the extracted text reaches `minChars`.
3. DonSeTch `web_fetch` (answers only when `content_ok` is true, `content_complete` is not false, and chars reach `minChars`; incomplete means escalate, never present partial as complete).
4. Crawl4AI `/md` (reads the `markdown` / `fit_markdown` fields as text; the response read itself is unbounded today).
5. Obscura (skipped for document URLs).
6. Bladebro public extract. Current behavior: enabled when the caller reports `public_page_unavailable`; at library level a caller can also force it with `deps.allowPublicExtract` (the CLI does not expose that override). Norm: browser escalation only on an explicit public-unavailable signal, because a login wall is not a miss.

Stack search: DonSeTch `web_search`, then Agent Reach for its channels.
Interactive or authenticated need: `selectResearchProvider` hands off to BrowserOS neo over MCP only with explicit authorization; it never creates credentials and never assumes a login.

Standalone helper route (`skills/pi-data-search/bin/search.mjs`), for installs without the stack:

1. HTTP
2. Configured Crawl4AI (`/crawl` by default configuration)
3. Playwright (opt-in) - DEPRECATED in contract v1: the standalone Playwright scrape service was retired in the stack (architecture decision pt. 1, WF-08; the `firecrawl-playwright` worker inside the Firecrawl compose stack is a different component and is not a standalone route). The opt-in fallback stays until contract v2 so existing standalone installs keep working; new installs should not depend on it.

Gaps recorded in v1 (follow-ups, not silent divergences):

- The standalone helper has no DonSeTch adapter and uses Crawl4AI `/crawl` where the stack uses `/md`.
- Lightpanda is retired in the stack (replaced by Obscura); the standalone matrix keeps it as an explicit-only CDP reference row and the helper does not implement it.

## Stop rules

Norm (contract requirement for both implementations):

- Gated statuses `401`, `403`, `407`, `429` stop the chain. They are access decisions, not provider outages, and never authorize a browser bypass.
- A login wall or challenge page returned with HTTP 200 is a gate: it stops escalation the same way.
- A rate-limit response does not authorize bypass by any route.
- Unsafe destinations (non-http(s), embedded credentials, non-public addresses) stop before any request.
- Provider errors, empty results, mismatched source URLs and unsupported formats are failures, never evidence. Unsupported formats also stop escalation: binary documents belong to the document route, not to a generic browser fallback.

Current conformance:

- Standalone helper: enforced in the helper request path. Unsafe destinations stop before any provider request (recorded as a validation attempt); unsupported-format, login-wall and challenge detection stop after the response begins.
- Stack seam at `b6c9744`: gated responses stop only the plain-HTTP and Crawl4AI steps. A DonSeTch rate limit becomes `RATE_LIMITED`, is recorded, and the chain continues to Crawl4AI. There is no login-wall/challenge classification in `runEscalatingRead` (plain HTTP answers on length alone). Destination validation before plain/AnyDoc/Crawl4AI requests is absent (see parity matrix). These are recorded gaps (T06.2-DRS1, T06.5), not contract-compliant behavior.

## Security parity matrix

| Control | Standalone helper | Data Research Stack seam at `b6c9744` | Status |
| --- | --- | --- | --- |
| Public destination validation | All helper-owned requests except operator-configured Crawl4AI/Playwright endpoints, which are trusted endpoints allowed private addresses on their own origin only and never for the target document; the exported API's `allowPrivateNetwork` is an explicit caller option used by tests and trusted endpoints, and no CLI flag or environment variable enables it; every DNS answer checked | Bladebro preflight validates and fails closed on any non-public answer; DonSeTch checks only the http(s) scheme; Obscura has an internal private-network guard with an allow flag; plain/AnyDoc/Crawl4AI paths do not validate the target | GAP: T06.2-DRS1 |
| Pinned DNS (no TOCTOU) | `node:http(s)` lookup pinned to validated addresses, Host/SNI/cert tied to hostname | Bladebro preflight pins; plain `fetch` does not | GAP (T06.2-DRS1) |
| Redirects | Per-hop revalidation, 5 hops, no https downgrade, provider endpoints same-origin only | Bladebro resolves and revalidates per hop; other paths use fetch/provider defaults | GAP (follow-up) |
| Gated/challenge stop | Yes (`GATED_DESTINATION`, `CHALLENGE_PAGE`) | Gated stops plain/Crawl4AI only; no 200 login/challenge classification | PARTIAL (T06.5) |
| Response size bound | 2 MB default per response | No explicit bound on plain `response.text()` or Crawl4AI `response.json()` reads | GAP (T06.2-DRS2) |
| Time bounds | Per-request deadline (default 10 s) covering DNS + body; DNS capped at 2 s | Per-call timeouts: 15 s seam default passed to adapters including AnyDoc (AnyDoc's 120 s applies only when called standalone), 10 s Bladebro preflight, 2 s Bladebro DNS | Present both; no shared overall budget yet (T08) |
| Credential-safe failures | Stable codes, sanitized descriptions, no upstream bodies/userinfo in attempts | Attempts record adapter `error.message` values verbatim | GAP (T06.2-DRS2) |
| Citation masking | Sensitive query values masked, userinfo stripped, identity otherwise preserved | Stack publishes bounded items; no equivalent masking in the seam | GAP (follow-up) |

Residual boundary, both repositories: when a provider (DonSeTch engine, Crawl4AI browser, Obscura, the Bladebro binary after preflight, BrowserOS) resolves and fetches a hostname itself, that provider's resolution is outside the helper's pinning. Pinned DNS protects only connections the caller makes directly.

## Evidence schema v1

Helper output (JSON): `records[]`, `failures[]`, `truncated`, `omitted`, `omittedRecords`, `omittedFailures`, `skipped`, `status`, `code`.

`status` is decided before output truncation and is one of `complete`, `partial`, `failed`, `cancelled`, `budget_exhausted`. `code` is null on `complete`/`partial`; otherwise `CANCELLED`, `BUDGET_EXHAUSTED`, or the first failure code that made the run `failed`. `skipped` counts URLs never attempted because a budget stopped the run.

Record fields: `url`, `title`, `text`, `provider`, `providers[]`, `sourceType`, `retrievedAt`, `freshness {status, ageDays}`, `retrieval {at, ageDays}`, `citation {url, title, retrievedAt}`, `attempts[]` (failed attempts before the answering provider; empty for a first-attempt success), `duplicateUrls[]` (aliases that resolve to this record).

Rules:

- `freshness` describes the source publication/update date only. `retrieval` is separate: a recent retrieval never makes a source look recently published.
- The output budget counts record and citation URLs, duplicate URLs, serialized attempts, both title copies and text. `truncated` is set when text or a title was clipped to fit that budget, or when any record, failure, or URL was omitted/skipped. `omittedRecords` and `omittedFailures` count what presentation truncation dropped from each array; `omitted` is their sum. All three stay accurate even when the retained arrays are empty.
- Two semantics changed in 1.1.0 and are versioned here, not silently redefined: title-only clipping now sets `truncated`, and `omitted` now includes omitted failures in addition to omitted records (the additive counters spell out both). The budget is enforced on the emitted indented JSON measured in UTF-8 bytes (`--max-chars`); below the minimal envelope size the budget is a soft floor: a valid minimal envelope is emitted with accurate counts instead of invalid JSON.
- Runtime budgets are shared across the whole run: `deadlineMs` (monotonic overall deadline propagated to DNS, HTTP and provider adapters), `maxUrls` (URLs attempted), and `maxAttempts` (provider attempts). No new attempt starts after exhaustion. Exhaustion or cancellation keeps partial records and reports `budget_exhausted`/`cancelled`; the CLI exits non-zero for `failed`, `budget_exhausted`, and `cancelled` based on `status`, never on post-truncation array lengths.
- Changes are additive within v1. Removing or renaming a field requires a new contract major version.

## Budgets (defaults)

| Budget | Standalone | Stack seam |
| --- | --- | --- |
| Per-request timeout | 10 s (`RESEARCH_HTTP_TIMEOUT_MS`) | 15 s seam default, passed to adapters |
| DNS timeout | 2 s | 2 s (Bladebro preflight) |
| Response bytes | 2,000,000 (`RESEARCH_MAX_BYTES`) | unbounded today (gap above) |
| Redirect hops | 5 | 5 (Bladebro) |
| Accept threshold | structural classification; no fixed char gate | `minChars` 200 plus DonSeTch verdicts |
| Output | 20 records / 12,000 chars (`--max-results`, `--max-chars`) | adapter-bounded items |
| Runtime | overall deadline (`--deadline-ms`), attempted URLs (`--max-urls`), provider attempts (`--max-attempts`); unlimited by default | seam timeout only (gap) |

## Drift detection

In-repository (automated, `tests/routing-contract.test.mjs`):

- Provider attempt order in `search.mjs` must match this contract (source-level check).
- `GATED_STATUSES` and `STOP_CODES` exported by the helper must equal the contract values (semantic check by import).
- This contract version and the evidence schema fields must stay present in the docs the skill loads.

Cross-repository (manual procedure until both sides publish stable refs):

1. Pin the data-research-stack SHA under review (never a dirty tree).
2. Re-run the inventory: `runEscalatingRead` order, gated set, document extensions, DonSeTch verdict fields, Bladebro preflight.
3. Compare against the route graph, stop rules and parity matrix above; any difference updates this contract version or opens a follow-up ticket before code changes land on either side.

Follow-up tickets recorded by v1.0.0: T06.2-DRS1 (destination validation + pinned transport for the DRS plain/DonSeTch/Crawl4AI paths, and gated-stop coverage for every step), T06.2-DRS2 (response size bounds and attempt-message sanitization in DRS adapters), T06.3-DonSeTch (decide a standalone DonSeTch adapter or explicitly keep the gap), T06.4-DRS (stop document fall-through after failed conversion / `NEEDS_OCR`), T06.5 (provider-agnostic login/challenge classification in the stack seam), T08 (shared overall time/attempt budget).
