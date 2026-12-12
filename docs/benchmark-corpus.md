# Research quality acceptance corpus (Wave 4, PDS-08)

Small reproducible corpus for `research_search` / CLI `search`. Expand toward
30 queries only after these run cleanly. Live runs must record the exact
provider configuration (DonSeTch endpoint, `RESEARCH_ALLOW_HOSTED_KEYLESS`,
model) and distinguish live results from offline fixtures below.

## Queries

| # | Kind | Query / target | Expected |
| --- | --- | --- | --- |
| 1 | Pi extension API | `pi registerTool extension API TypeBox parameters execute signal` | Pi docs record, complete |
| 2 | GitHub repository state | `darkrei08 pi-data-search pull requests dev` | GitHub repo record; state facts cross-checked with `gh` |
| 3 | Node.js API docs | `node:http request lookup option pinned DNS Node 22 docs` | nodejs.org record |
| 4 | Version-specific docs | `TypeBox Type.Object optional integer api documentation` | versioned docs record |
| 5 | Competing libraries | `pi-web-search pi-web-access pi-search pi-web-core comparison` | ≥2 independent records |
| 6 | Recent changes | `Node.js 22 release notes http latest` | dated record, freshness reported |
| 7 | Conflicting sources | `pi-data-search stars github` (counts differ by source/time) | partial/complete with both citations, no silent pick |
| 8 | Italian institutional | `site:agenziaentrate.gov.it fattura elettronica conservazione` | .gov.it record |
| 9 | Unavailable provider | same query 1 with default policy (no opt-in) | `failed` / `NO_SEARCH_PROVIDER`, exit 1 |
| 10 | Cancellation | query 1 with `--deadline-ms 50` against a slow source | `budget_exhausted` or `cancelled`, bounded elapsed |

## Metrics per run

status/code, records + citations correctness (spot-check URL resolves and
title matches), selected sources, duplicate fetches (`duplicates` in
discovery, `duplicateUrls` in records), provider attempts
(`budget.attemptsUsed` when exposed), elapsed ms, emitted bytes
(`serializedBytes`), paid API consumption (must be 0).

Offline fixtures (deterministic, CI): `tests/pi-data-search.test.mjs`
discovery/searchQuery suites with loopback fake MCP/article servers.

## Status

Wave 4 smoke (not a corpus run): delegated researcher Pi session,
`research_search "pi-data-search github"` with operator opt-in →
`status=complete`, 2 records (`github.com/darkrei08/pi-data-search`,
`github.com/leing2021/pi-search`). Full corpus execution remains open
under PDS-08/PDS-09.
