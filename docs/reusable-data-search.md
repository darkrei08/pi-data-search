# Reusable Data Search

`skills/reusable-data-search` is the Pi instruction contract and `skills/reusable-data-search/bin/search.mjs` is its credential-safe, deterministic evidence helper.

The standalone repository owns these reusable assets. The [Data Research Stack](https://github.com/darkrei08/data-research-stack) owns service deployment and provider infrastructure. Use the stack's documented service endpoints when configured; do not copy its compose files, credentials, browser profiles, volumes, or generated setup files into this repository.

## Install

```bash
ln -sfn "$PWD/skills/reusable-data-search" ~/.pi/agent/skills/reusable-data-search
```

Reload Pi after changing its skill configuration. The helper uses only Node.js built-ins and can be run directly:

```bash
node skills/reusable-data-search/bin/search.mjs \
  --url https://example.com \
  --max-results 10 --max-chars 12000 --json
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `RESEARCH_HTTP_TIMEOUT_MS` | `10000` | Per-provider request timeout |
| `RESEARCH_MAX_BYTES` | `2000000` | Maximum response bytes before parsing |
| `RESEARCH_MAX_AGE_DAYS` | `30` | Freshness threshold when no publication/update date is available |
| `CRAWL4AI_URL` | unset | Full Crawl4AI endpoint, normally `http://127.0.0.1:11235/crawl` in the stack |
| `CRAWL4AI_API_TOKEN` | unset | Crawl4AI bearer token; keep it in ignored environment configuration |
| `PLAYWRIGHT_URL` | unset | Full Playwright endpoint, normally `http://127.0.0.1:3000/scrape` in the stack |
| `RESEARCH_ENABLE_PLAYWRIGHT` | unset | Must be `1` to permit the last fallback |

Do not put tokens in skill files, command arguments, fixtures, citations, or output. Firecrawl is consumed through the configured local Pi MCP bridge; inspect its live tool list and use only the tools it advertises. BrowserOS login use requires explicit human authorization and a dedicated profile. Scrapling has no fixed standalone endpoint in this repository: use only its configured direct MCP/UI extraction surface.

## Route ownership

Choose one route owner from [`skills/reusable-data-search/references/providers.md`](../skills/reusable-data-search/references/providers.md) from the declared need. The owners are intentionally non-overlapping:

- **HTTP** owns known public static pages and standard HTTP APIs.
- **Firecrawl** owns search, site crawl, scrape, parse, and Markdown through live Firecrawl MCP tools.
- **Crawl4AI** owns configured JavaScript-capable crawl and structured extraction.
- **Lightpanda** owns lightweight JavaScript rendering through an existing CDP adapter.
- **BrowserOS** owns interactive or authenticated/stateful sessions after explicit human authorization.
- **Playwright** owns only remaining full-browser compatibility, and only as the opt-in final helper fallback.
- **Scrapling** owns resilient direct extraction against anti-bot or fingerprint protection through configured MCP/UI extraction.
- **Scrape_01** owns durable datasets, checkpoints, deduplication, and repair, never ad-hoc search.

Only the zero-dependency helper performs automatic fallback, and its route is exactly `HTTP -> configured Crawl4AI -> opt-in Playwright`. Pi must not fan out, duplicate a route through another provider, or silently switch an explicit route after an authorization or configuration failure.

## Agent Reach and authenticated social research

Agent Reach is an optional public-read capability for social platforms that the public routes cannot read. There is no installed skill named `agent-reach`; the related [`data-research-stack`](https://github.com/darkrei08/data-research-stack) adapter owns the optional `Panniantong/Agent-Reach` `v1.6.1` installation from a GitHub release, never from PyPI. This repository does not vendor or require it.

- Use the existing HTTP, Firecrawl, or Crawl4AI owner first for public social and official-source pages.
- Select Agent Reach explicitly only when that route reports an unsupported platform or missing body/subtitles; keep its `public-read` profile and explicit failure codes.
- Use BrowserOS for authenticated or stateful sources only after explicit human authorization and with a dedicated profile.
- Never silently turn a `NEED_LOGIN`, rate-limit, or platform block into a BrowserOS attempt.

For resumable research, `createAgentReachSession` records only the dedicated profile handle, opaque session handle, authorization time, canonical URLs, titles, source identity, retrieval time, freshness, and bounded citations. It strips URL userinfo and sensitive query parameters and ignores unknown or secret-shaped fields. Never extract, print, copy, persist, transmit, or commit cookies, localStorage, refresh tokens, credentials, or raw authenticated page content. To resume, reload the safe reference, ask the operator to reauthorize the same dedicated profile, and attach a fresh session handle; the reference is a citation index, not a credential.

See [`references/agent-reach.md`](../skills/reusable-data-search/references/agent-reach.md) for the route table, authorization boundary, lifecycle, and example.

## Research workflow

- **Discovery**: use an available Pi search tool to find candidate URLs; select Firecrawl for live search/crawl capability or pass selected URLs to the helper.
- **Technical documentation**: prefer an official documentation URL or Context7 when available. Record the library/version and retrieval time.
- **GitHub**: prefer repository, release, issue, or source URLs. Keep canonical URLs and distinguish source facts from inferred behavior.
- **Comparisons**: collect at least two independent canonical sources, deduplicate them, record disagreements, and cite every conclusion.
- **Social sources**: keep public routes first; use Agent Reach `public-read` only as an explicit fallback for an unsupported or body-missing public platform.
- **Authenticated sources**: use BrowserOS only after operator authorization and a dedicated profile. Record a safe session reference, then release the session when the authorization window ends.
- **Freshness**: `fresh` means the retrieved or known source date is within `RESEARCH_MAX_AGE_DAYS`; `stale` means older; `unknown` means no trustworthy date. Do not silently treat unknown as fresh.
- **Fallback**: follow only the selected matrix row. For helper-owned URLs, use HTTP, then configured Crawl4AI, then opt-in Playwright once each; explicit Firecrawl, Lightpanda, BrowserOS, Scrapling, and Scrape_01 routes do not become automatic attempts. If a provider is unavailable, preserve its attempt error and continue without inventing evidence.

## Output contract

The helper emits `records`, `failures`, `truncated`, and `omitted`. Each record includes `citation`, `freshness`, `provider`, `sourceType`, and bounded `text`. Agent Reach session references include `capability`, `route`, `authorization`, `profile`, `session`, `retrievedAt`, bounded `sources`, `truncated`, and `omitted`; source entries never include page bodies or secrets.

## Verification

Run the exact commands recorded in [`evidence-and-blockers.md`](evidence-and-blockers.md). The functional tests use loopback mocks, no real credentials, and assert citations, freshness, deduplication, context limits, Crawl4AI fallback, and credential-safe provider exhaustion.
