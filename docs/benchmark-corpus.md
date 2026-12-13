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
`github.com/leing2021/pi-search`).

Wave 5 engine corpus run (`benchmark --allow-hosted-keyless`, DonSeTch
localservice at 127.0.0.1:8765, zero paid consumption): **10/10 encoded
expectations met** under the benchmark's own criteria (queries 1-8:
`complete`/`partial` with >=1 retrieved record; query 9: failed under
default policy; query 10: bounded non-complete within 5 s). This does NOT
by itself verify the stricter per-query expectations in the table above
(>=2 independent records for query 5, both conflicting citations for
query 7, specific domains for queries 1-4/8): those remain NOT VERIFIED
except one spot-check — query 3 returned the official `nodejs.org` v22
docs record, and gated candidates failed closed as
`GATED_DESTINATION`. Queries 1-8 landed `partial` (some candidates
failed retrieval), query 9 `NO_SEARCH_PROVIDER`, query 10
`BUDGET_EXHAUSTED` at 53 ms. Machine-readable results:
`docs/benchmark-results.json`.
Sets A/B/C ran 2026-12-13 after the Wave 5 propagation fix (PR #35,
upstream pi-extensible-workflows#19). Full per-set bundles and strict
verdicts: `docs/benchmark-results-bc.json`; session evidence:
`docs/wave5-sessions.md`.

Strict verdicts against the table above: PASS on queries 1, 3, 6, 8 in
all sets; query 2 PASS in A/B but FAIL in C (wrong repo record); queries
4, 5, 7 FAIL strict in every set (4: repo record instead of TypeBox
versioned docs; 5 and 7: exactly one record where the expectation needs
a comparison or a conflicting pair). Retrieval typically yields one
record per query: budget/attempts exhaust on failures before a second
record lands. Set C first runs also showed intermittent
`TOOL_NOT_REGISTERED` in children of a fresh parent without the shim
selector; the warm-parent run completed all queries.
