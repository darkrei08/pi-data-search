# Provider routing contract
ODD specification for the provider-routing update in the reusable Data Search Pi skill.
Source of truth for the scoped contract, tests, verification, and local commit.

## Specs

1. **S1**: "classify HTTP, Firecrawl, Crawl4AI, Lightpanda, BrowserOS, Playwright, Scrapling, and Scrape_01 for Data Search; make Pi agents use each only when appropriate; eliminate overlap through explicit route ownership."
2. **S2**: "Implement the smallest contract-first update: add an ODD task file before other writes, update SKILL.md, provider references, and documentation so the Pi agent has a deterministic route matrix, escalation/fallback rules, auth boundaries, bounded outputs, and explicit non-overlap (Scrape_01 durable datasets, BrowserOS authorized interactive, Lightpanda via CDP adapter, Firecrawl via live MCP tools, Playwright compatibility fallback, Scrapling direct MCP/UI extraction)."
3. **S3**: "Add focused tests that assert the provider matrix is complete and does not imply duplicate automatic attempts."
4. **S4**: "Do not add dependencies or services."
5. **S5**: "Run the exact Node tests and syntax/diff checks."
6. **S6**: "Make one local Conventional Commit after checks; do not push, open PR, merge, or publish."

## Tasks

- T1 (S1-S2): Define one deterministic route matrix and ownership/escalation contract in the skill, provider references, and documentation. Route: skills/reusable-data-search, docs. Commit: HEAD (`feat: define data search provider routing`).
- T2 (S3-S5): Add focused matrix completeness/non-overlap tests and run the requested Node, syntax, smoke, and diff checks. Route: tests and verification. Commit: HEAD (`feat: define data search provider routing`).
- T3 (S6): Inspect the final diff and create one local Conventional Commit only. Route: local repository delivery. Commit: HEAD (`feat: define data search provider routing`).

## Log

L1: Work only in /root/git/personale/pi.dev/pi-data-search/.worktrees/provider-routing on branch work/provider-routing. Read the standalone reusable-data-search skill, provider references, docs/evidence-and-blockers.md, and existing tests before editing. User request: classify HTTP, Firecrawl, Crawl4AI, Lightpanda, BrowserOS, Playwright, Scrapling, and Scrape_01 for Data Search; make Pi agents use each only when appropriate; eliminate overlap through explicit route ownership. Implement the smallest contract-first update: add an ODD task file before other writes, update SKILL.md, provider references, and documentation so the Pi agent has a deterministic route matrix, escalation/fallback rules, auth boundaries, bounded outputs, and explicit non-overlap (Scrape_01 durable datasets, BrowserOS authorized interactive, Lightpanda via CDP adapter, Firecrawl via live MCP tools, Playwright compatibility fallback, Scrapling direct MCP/UI extraction). Add focused tests that assert the provider matrix is complete and does not imply duplicate automatic attempts. Do not add dependencies or services. Run the exact Node tests and syntax/diff checks. Make one local Conventional Commit after checks; do not push, open PR, merge, or publish. Allowed edit surfaces: skills/reusable-data-search/**, docs/**, tests/**, odd/tasks/**, package metadata only if strictly required. Return SHA, paths, checks, and remaining limitations.

## Evidence

- Task file created before any source, documentation, or test edits.
- Required source and test files were read before editing.
- Provider matrix covers HTTP, Firecrawl, Crawl4AI, Lightpanda, BrowserOS, Playwright, Scrapling, and Scrape_01 exactly once.
- Automatic helper modes are limited to HTTP first, Crawl4AI second, and opt-in Playwright final; the other five providers are explicit only.
- `node --check skills/reusable-data-search/bin/search.mjs`: PASS.
- `node --test tests/reusable-data-search.test.mjs`: PASS, 6 tests.
- `node skills/reusable-data-search/bin/search.mjs --url https://example.com --json`: PASS, HTTP record returned with no failures.
- `npm pack --dry-run`: PASS, package contains 8 intended files.
- `git diff --check`: PASS.
- Local commit created as `HEAD` with message `feat: define data search provider routing`; no push, PR, merge, or publish was performed.
