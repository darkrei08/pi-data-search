# Provider contract

This file records the provider routes the skill is allowed to use. The route evidence was verified against `data-research-stack@bc5f836` on 2026-11-19; the standalone helper was originally published from `346faba`. That repository owns service deployment; this standalone repository owns only the reusable skill and helper.

## Deterministic route matrix

Select one owner from this table based on the declared research need. The final column describes the only automatic helper attempt allowed for that provider; `explicit only` means Pi must select it deliberately and the helper must not invoke it.

| Provider | Route owner and verified surface | Choose only for | Auth boundary | Bounded output | Helper mode |
| --- | --- | --- | --- | --- | --- |
| HTTP | `search.mjs` requests the selected `http(s)` URL | Known public static pages and standard HTTP APIs | No credential is added; the URL must be HTTP(S) | 2,000,000-byte response cap, 10s default timeout, `--max-results`, and `--max-chars` | automatic: first |
| Firecrawl | Pi's configured Firecrawl MCP bridge, normally `http://127.0.0.1:3010/mcp` | Search, site crawl, scrape, parse, or Markdown when live MCP tools advertise that capability | Inspect live MCP `tools/list`; never guess a REST route or put credentials in prompts | Apply the output contract and `--max-results`/`--max-chars` at synthesis | explicit only |
| Crawl4AI | `search.mjs` posts to `${CRAWL4AI_URL}`; stack default `http://127.0.0.1:11235/crawl`; health `GET /health` | JavaScript-capable crawl and structured extraction after the HTTP attempt | Bearer token from `CRAWL4AI_API_TOKEN`; never print it; payload is `{ "urls": [...] }` | Same helper response and context bounds | automatic: second |
| Lightpanda | Existing CDP adapter reads `GET http://127.0.0.1:9222/json/version` by default | Lightweight JavaScript rendering when a CDP adapter is appropriate | CDP is an integration boundary; do not hand-roll the protocol | The adapter must return bounded text and citations | explicit only |
| BrowserOS | BrowserOS neo viewer on configured `NEO_VNC_PORT` (commonly `6080` or `7080`) and MCP `NEO_MCP_PORT` (commonly `9010`) | Interactive, authenticated, or stateful user sessions | Dedicated profile plus explicit human authorization; never assume login or probe another port | Extract only bounded, cited evidence from the authorized session | explicit only |
| Playwright | `search.mjs` posts `{ "url": "https://..." }` to `${PLAYWRIGHT_URL}`; health `GET /health` | Remaining browser compatibility that needs a full browser after earlier helper routes | Requires `RESEARCH_ENABLE_PLAYWRIGHT=1` and `PLAYWRIGHT_URL`; HTTP(S) only | Same helper response and context bounds | automatic: final (opt-in) |
| Scrapling | Configured direct MCP/UI extraction surface; no fixed standalone endpoint | Resilient direct extraction against anti-bot or fingerprint protection | Use only the live configured MCP/UI session; never invent a service URL or credential | Return bounded text through the output contract | explicit only |
| Scrape_01 | Dataset API/CLI, with CDP adapter use where configured; default health `GET http://127.0.0.1:8787/api/ping` and summary `/api/summary` | Durable datasets, checkpoints, deduplication, and repair | Service-owned configuration and profile | Enforce dataset pagination/checkpoints plus the output contract | explicit only |

## Agent Reach capability

Agent Reach is not a provider row and has no automatic helper attempt. It is an optional public-read capability owned by `data-research-stack` and installed from the pinned `Panniantong/Agent-Reach` GitHub release, never from PyPI. This repository does not vendor or require it. Select it explicitly only when the existing public route reports `unsupported`, `missing_body`, or `missing_subtitles`; otherwise the existing HTTP, Firecrawl, or Crawl4AI owner keeps the work. A `NEED_LOGIN` or platform-blocked result is an authorization boundary, not permission to switch to BrowserOS.

Authenticated or stateful social sources remain on the BrowserOS row. After explicit human authorization and use of a dedicated profile, persist only non-secret profile/session handles, canonical URLs, retrieval time, source identity, freshness, and bounded citations through `createAgentReachSession`. Cookies, localStorage, refresh tokens, credentials, and raw authenticated page bodies are never extracted, printed, copied, persisted, transmitted, or committed.

See [`agent-reach.md`](agent-reach.md) for the route decision, operator authorization, session lifecycle, and resumption example.

## Escalation and unavailable providers

Route selection is need-based, not a provider fan-out. The deterministic helper alone may try `HTTP -> configured Crawl4AI -> opt-in Playwright`, once per provider and in that order. Firecrawl is not a hidden helper fallback; Lightpanda uses a CDP adapter; BrowserOS uses an explicitly authorized interactive session; Scrapling uses direct MCP/UI extraction; and Scrape_01 owns persistent dataset work. Do not invoke two owners for the same need or retry an explicit route through an unrelated owner.

If a selected provider is absent, disabled, unauthorized, or returns an error, retain the failure in `failures[].attempts` when the helper owns the attempt, or report the blocked explicit route without guessing a replacement. Continue only to the fallback named by the selected row. Never fabricate a result.

## Evidence sources

- Canonical service owner: https://github.com/darkrei08/data-research-stack
- Pinned route evidence: `data-research-stack@bc5f836` (current routing and local credential contract); initial standalone extraction: `346faba`.
- Crawl4AI self-hosting/API: https://docs.crawl4ai.com/core/self-hosting/
- Firecrawl MCP: https://docs.firecrawl.dev/mcp-server
- Playwright Docker: https://playwright.dev/docs/docker
- Lightpanda CDP source: https://github.com/lightpanda-io/browser
- Optional Agent Reach release: https://github.com/Panniantong/Agent-Reach/releases/tag/v1.6.1 (verified through `data-research-stack@e8f2c82`; not installed by this repository)
