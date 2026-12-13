# Pi Data Search

`skills/pi-data-search` is the Pi instruction contract and `skills/pi-data-search/bin/search.mjs` is its credential-safe, deterministic evidence helper.

Routing ownership, the shared route graph, security parity and the evidence schema are defined in [routing-contract.md](routing-contract.md) (contract v1).

`pi-data-search` is this project: skill, helper, tests, and this contract live here. Use configured provider endpoints when available; never put credentials, browser profiles, volumes, or generated setup files in this repository.

## Install

```bash
ln -sfn "$PWD/skills/pi-data-search" ~/.pi/agent/skills/pi-data-search
```

Reload Pi after changing its skill configuration. The helper uses only Node.js built-ins and can be run directly:

```bash
node skills/pi-data-search/bin/search.mjs \
  --url https://example.com \
  --max-results 10 --max-chars 12000 --json
```

Subcommand forms are equivalent: `read <url>` ≡ `--url`, `search <query>` ≡ `--query` (query and URL/fetch modes remain mutually exclusive). Discovery is policy-blocked by default (`NO_SEARCH_PROVIDER`); `--allow-hosted-keyless` or `RESEARCH_ALLOW_HOSTED_KEYLESS=1` opts in. Default overall deadline: 120 s (`--deadline-ms`).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `RESEARCH_HTTP_TIMEOUT_MS` | `10000` | Per-provider request timeout |
| `RESEARCH_MAX_BYTES` | `2000000` | Maximum response bytes before parsing |
| `RESEARCH_MAX_AGE_DAYS` | `30` | Freshness threshold for a source publication/update date; retrieval age is reported separately in `retrieval.ageDays` |
| `CRAWL4AI_URL` | unset | Full Crawl4AI endpoint, normally `http://127.0.0.1:11235/crawl` when configured locally |
| `CRAWL4AI_API_TOKEN` | unset | Crawl4AI bearer token; keep it in ignored environment configuration |
| `PLAYWRIGHT_URL` | unset | Full Playwright endpoint, normally `http://127.0.0.1:3000/scrape` when configured locally |
| `RESEARCH_ENABLE_PLAYWRIGHT` | unset | Must be `1` to permit the last fallback |

Do not put tokens in skill files, command arguments, fixtures, citations, or output. Firecrawl is consumed through the configured local Pi MCP bridge; inspect its live tool list and use only the tools it advertises. BrowserOS login use requires explicit human authorization and a dedicated profile. Scrapling has no fixed standalone endpoint in this repository: use only its configured direct MCP/UI extraction surface.

## Route ownership

Choose one route owner from [`skills/pi-data-search/references/providers.md`](../skills/pi-data-search/references/providers.md) from the declared need. The owners are intentionally non-overlapping:

- **HTTP** owns known public static pages and standard HTTP APIs.
- **Firecrawl** owns search, site crawl, scrape, parse, and Markdown through live Firecrawl MCP tools.
- **Crawl4AI** owns configured JavaScript-capable crawl and structured extraction.
- **Lightpanda** is retired in contract v1 (reference only, never selectable); it formerly owned lightweight JavaScript rendering through an existing CDP adapter.
- **BrowserOS** owns interactive or authenticated/stateful sessions after explicit human authorization.
- **Playwright** is deprecated in contract v1 (compat only, not for new installs) and owns only remaining full-browser compatibility, and only as the opt-in final helper fallback.
- **Scrapling** owns resilient direct extraction against anti-bot or fingerprint protection through configured MCP/UI extraction.
- **Scrape_01** owns durable datasets, checkpoints, deduplication, and repair, never ad-hoc search.

Within Pi routing, only the zero-dependency helper performs automatic fallback, and its route is exactly `HTTP -> configured Crawl4AI -> opt-in Playwright` (deprecated in contract v1; see [routing-contract.md](routing-contract.md)). That helper route and the companion deployment's `runEscalatingRead` escalation are two different routes defined by the same contract: the helper never invokes the companion escalation, and Playwright is the final step of the helper route only, not of the companion route. Pi must not fan out, duplicate a route through another provider, or silently switch an explicit route after an authorization or configuration failure.

## Research workflow

- **Discovery**: use an available Pi search tool to find candidate URLs; select Firecrawl for live search/crawl capability or pass selected URLs to the helper.
- **Technical documentation**: prefer an official documentation URL or Context7 when available. Record the library/version and retrieval time.
- **GitHub**: prefer repository, release, issue, or source URLs. Keep canonical URLs and distinguish source facts from inferred behavior.
- **Comparisons**: collect at least two independent canonical sources, deduplicate them, record disagreements, and cite every conclusion.
- **Freshness**: `fresh` means the source publication/update date is within `RESEARCH_MAX_AGE_DAYS`; `stale` means older; `unknown` means no trustworthy source date. Retrieval age is a separate field (`retrieval.ageDays`): a recent retrieval never makes a source look recently published. Do not silently treat unknown as fresh.
- **Fallback**: follow only the selected matrix row. For helper-owned URLs, use HTTP, then configured Crawl4AI, then opt-in Playwright once each; explicit Firecrawl, BrowserOS, Scrapling, and Scrape_01 routes do not become automatic attempts (Lightpanda is retired, reference only). Recoverable failures (network error, 5xx, empty result) preserve the attempt error and continue to the next helper step; terminal gates (401/403/407/429, helper stop codes, rejected configuration, unauthorized explicit route) stop the route, preserve the failure, and name the operator action; missing Crawl4AI configuration only records `PROVIDER_NOT_CONFIGURED` and the chain continues, disabled or unconfigured Playwright records `PROVIDER_DISABLED` and ends the chain by exhaustion as the final step, while missing configuration on an explicitly selected route stops that route. Never invent evidence.

## Output contract

The helper emits `records`, `failures`, `truncated`, and `omitted`. Each record includes `citation`, `freshness`, `retrieval`, `retrievedAt`, `provider`, `sourceType`, and bounded `text`.

## Verification

Run the exact commands recorded in [`evidence-and-blockers.md`](evidence-and-blockers.md). The functional tests use loopback mocks, no real credentials, and assert citations, freshness, deduplication, context limits, Crawl4AI fallback, and credential-safe provider exhaustion.
