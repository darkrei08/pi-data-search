# Provider contract

This file records the provider routes the skill is allowed to use. `pi-data-search` owns the skill, helper, and this contract; provider deployments run under operator configuration.

## Deterministic route matrix

Select one owner from this table based on the declared research need. The final column describes the only automatic helper attempt allowed for that provider; `explicit only` means Pi must select it deliberately and the helper must not invoke it.

| Provider | Route owner and verified surface | Choose only for | Auth boundary | Bounded output | Helper mode |
| --- | --- | --- | --- | --- | --- |
| HTTP | `search.mjs` requests the selected `http(s)` URL | Known public static pages and standard HTTP APIs | No credential is added; the URL must be HTTP(S) | 2,000,000-byte response cap, 10s default timeout, `--max-results`, and `--max-chars` | automatic: first |
| Firecrawl | Pi's configured Firecrawl MCP bridge, normally `http://127.0.0.1:3010/mcp` | Search, site crawl, scrape, parse, or Markdown when live MCP tools advertise that capability | Inspect live MCP `tools/list`; never guess a REST route or put credentials in prompts | Bound output at synthesis (`maxResults` default 20, `maxChars` default 12000); `--max-results`/`--max-chars` are helper CLI flags only, not Firecrawl controls | explicit only |
| Crawl4AI | `search.mjs` posts to `${CRAWL4AI_URL}`; operator default `http://127.0.0.1:11235/crawl`; health `GET /health` | JavaScript-capable crawl and structured extraction after the HTTP attempt | Bearer token from `CRAWL4AI_API_TOKEN`; never print it; payload is `{ "urls": [...] }` | Same helper response and context bounds | automatic: second |
| Lightpanda | Existing CDP adapter reads `GET http://127.0.0.1:9222/json/version` by default | RETIRED in contract v1 — reference row only, do not select (replaced by Obscura in the companion deployment): lightweight JavaScript rendering when a CDP adapter is appropriate | CDP is an integration boundary; do not hand-roll the protocol | The adapter must return bounded text and citations | reference only — never select |
| BrowserOS | BrowserOS neo viewer `http://127.0.0.1:6080/` and MCP `http://127.0.0.1:9010` by default | Interactive, authenticated, or stateful user sessions | Dedicated profile plus explicit human authorization; never assume login | Extract only bounded, cited evidence from the authorized session | explicit only |
| Playwright | `search.mjs` posts `{ "url": "https://..." }` to `${PLAYWRIGHT_URL}`; health `GET /health` | DEPRECATED in contract v1, compat only — not for new installs: remaining browser compatibility that needs a full browser after earlier helper routes | Requires `RESEARCH_ENABLE_PLAYWRIGHT=1` and `PLAYWRIGHT_URL`; HTTP(S) only | Same helper response and context bounds | automatic: final (opt-in) |
| Scrapling | Configured direct MCP/UI extraction surface; no fixed standalone endpoint | Resilient direct extraction against anti-bot or fingerprint protection | Use only the live configured MCP/UI session; never invent a service URL or credential | Return bounded text through the output contract | explicit only |
| Scrape_01 | Dataset API/CLI, with CDP adapter use where configured; default health `GET http://127.0.0.1:8787/api/ping` and summary `/api/summary` | Durable datasets, checkpoints, deduplication, and repair | Service-owned configuration and profile | Enforce dataset pagination/checkpoints plus the output contract | explicit only |

## Escalation and unavailable providers

Route selection is need-based, not a provider fan-out. The deterministic helper alone may try `HTTP -> configured Crawl4AI -> opt-in Playwright`, once per provider and in that order. A gated response (`401`, `403`, `407`, `429`) stops the helper chain instead of escalating, and so does an unsafe destination: target URLs must be public `http(s)` without embedded credentials, and every redirect hop is re-checked. Explicitly configured provider endpoints (`CRAWL4AI_URL`, `PLAYWRIGHT_URL`) are trusted configuration, so they may point at loopback; research targets stay public and there is no global private-network bypass. The helper resolves a destination once, checks every returned address, and pins the connection to those addresses; a provider endpoint may only follow same-origin redirects, and tests inject an explicit lookup or per-call option instead of an environment switch. Firecrawl is not a hidden helper fallback; Lightpanda is retired (reference only, not selectable); BrowserOS uses an explicitly authorized interactive session; Scrapling uses direct MCP/UI extraction; and Scrape_01 owns persistent dataset work. Do not invoke two owners for the same need or retry an explicit route through an unrelated owner.

If a selected provider is absent, disabled, unauthorized, or returns an error, retain the failure in `failures[].attempts` when the helper owns the attempt, or report the blocked explicit route without guessing a replacement. Continue only to the fallback named by the selected row. Never fabricate a result.

Residual boundary: when Crawl4AI, Playwright or another provider fetches the target itself, that provider resolves the hostname independently. The helper's pinned lookup protects only the connections the helper makes, not a provider-managed browser or crawler.

## Response validation

- HTTP: a 2xx body is classified before it becomes evidence. Empty bodies, binary documents (content type or magic bytes), JavaScript shells and JSON error envelopes are not evidence; a login wall or challenge page is a gate and stops the chain. A short page with readable text is accepted: length alone never rejects content.
- Crawl4AI: `results[]` entries must be successful and belong to the requested URL; `markdown` may be a string or the `/crawl` object (`raw_markdown`, `fit_markdown`, ...), which is normalized to text instead of `[object Object]`. Empty or mismatched results are rejected. URL matching is exact after canonicalization (fragment, tracking parameters and userinfo removed): a result for a post-redirect URL or one carrying extra non-tracking parameters is reported as `URL_MISMATCH` instead of being guessed.
- The standalone helper does not call Crawl4AI `/md`; discovery is a separate bounded step (below), never a retrieval fallback.

## Discovery (PDS-05/PDS-06)

`search.mjs --query <text>` runs discovery first, then retrieves the candidates through the same helper budget. Candidates are **not evidence**: only retrieved records are.

- DonSeTch adapter (`bin/discovery.mjs`): talks MCP `web_search` to the existing local service (`DONSETCH_ENDPOINT`, or `http://127.0.0.1:${DONSETCH_PORT:-8765}/mcp`). No second instance is installed and no AGPL code is vendored; the service stays in the companion stack.
- Classification is explicit: the service is a **local service**, but its answering backends are **remote keyless indexes** (for example `github`, `stackexchange`). Local does not mean local-only, and keyless does not mean no external query is sent. Backend statuses from the provider meta block are reported per run in `discovery.backends[]`.
- Policy (`createPolicy`, defaults): `allowPaidProviders: false`, `allowHostedKeyless: false`, `allowLocalProviders: true`, `allowAuthenticatedBrowser: false`, `strictLocalOnly: false`. Paid providers and any provider with remote keyless backends — including DonSeTch — are blocked by default; enable DonSeTch explicitly with `--allow-hosted-keyless` or `RESEARCH_ALLOW_HOSTED_KEYLESS=1` after accepting that queries go to remote keyless indexes. `strictLocalOnly: true` blocks keyless-backend providers even when hosted keyless is allowed. When no provider is available under the policy the result is `status: failed` with `code: NO_SEARCH_PROVIDER` — never a silent fallback to another owner.
- Candidate URLs are validated before retrieval (`http(s)` only, no embedded credentials); invalid candidates are counted in `discovery.dropped`. Discovery shares the run budget (deadline, signal) with retrieval; `--max-candidates` bounds the candidate list (default 10, max 20).
- `--query` and `--url` are mutually exclusive.

## Evidence sources

- Project owner: https://github.com/darkrei08/pi-data-search
- Crawl4AI self-hosting/API: https://docs.crawl4ai.com/core/self-hosting/
- Firecrawl MCP: https://docs.firecrawl.dev/mcp-server
- Playwright Docker: https://playwright.dev/docs/docker
- Lightpanda CDP source: https://github.com/lightpanda-io/browser
