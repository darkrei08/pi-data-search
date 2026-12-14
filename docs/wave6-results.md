# Wave 6 results — cold-start, budget attribution, policy

> Historical record (2026-12-13). The `.pi/extensions/research.ts` selector prescribed here is superseded by the single-install contract: exactly one installed pi-data-search copy owns the research tools per session (see README "Consumer surface" and `docs/release-checklist.md`).

Date: 2026-12-13. Branch: `fix/cold-start-guard` (PR #37, base `dev` 20b42d2).
Pi: 1.10.0. PiWorkflow installed: 6.4.0 (repo checkout 6.3.0 — behavior verified on installed dist).

## 1. Cold-start registration (P0)

Verified root-cause chain for "research tools missing in workflow children":

1. **Superseded claim:** duplicate extension loads were believed harmless by design: loader `registerTool`
   overwrites same-name entries in the extension Map; runner `getAllTools` merges
   first-wins by name. The previous `Symbol.for`/`globalThis` guard was therefore
   unnecessary and harmful (suppresses registration in other sessions sharing the
   process; poisons retries after partial failure). **Removed.**
   (2026-12-14 correction: duplicate loads are not harmless on Pi 1.10.0 —
   the second copy fails its load and aborts the session; see
   `docs/release-checklist.md`.)
2. Workflow children load only selector-listed extensions. Selectors flow through
   layers (role-settings defaults → workflow settings → role → call); `!*` resets
   wipe earlier selections. (Superseded: no shim selector may be used any more;
   children receive the tools from the installed package by name.)
3. **Tools are opt-in by name** in child configuration. Defaults
   (`tools: ["tool_search"]` + MCP layers) never name `research_*`, so even a
   correctly selected extension exposes no research tools to the child model.
4. Authorization is fail-closed against live parent capabilities; unmatched
   selectors are dropped (or rejected by pi-herdr-orchestration preflight with
   an explicit error). The project-scope shim mechanism this section used is
   removed (single-install contract).

Historical recipe (superseded 2026-12-14 — do not use; the middle
`extensions` selector is precisely the duplicate-install defect): a delegated
researcher child named the three research tools explicitly and listed
built-in extensions after a `!*` reset. Today the installed package provides
the tools; name them at the call site and add no extension selector.
```

Results (run `569930b7`): 10/10 cold probes returned real `research_status` JSON
(`direct-fetch`, policy from operator settings); real `research_search` acceptance
`complete` with 3 citations (docs.pi.dev first); `edit`/`write`/`bash` absent in child.
Project settings (`.pi/pi-extensible-workflows/settings.json`,
`.pi/pi-ext-roles/settings.json`) declare the same selectors for repo sessions;
extensions selection through them is verified in run journals, but plain
role-only propagation still depends on session trust/layering upstream
(pi-ext-roles project layer was not applied in headless pane sessions) — call-site
selectors remain the deterministic path. Headless `pi -p` parents: NOT RUN
(environment stale-ctx extension errors, unrelated extensions).

## 2. PDS09-A/B budget attribution and fair-share fix

Measured on q4/q5/q7 (CLI `--json` bundles, default budget):

- Discovery: complete, 10 candidates, 0 dropped/duplicates.
- Retrieval: 5-6/10 succeed; failures gated/challenge/HTTP (npmjs, reddit,
  typebox.org). Cumulative attempts/bytes caps not binding at CLI defaults.
- Serialization: THE loss stage. `boundContext` let the first record clip to the
  entire remaining allowance under the 12000-char default (after reserving full
  discovery + failures bytes), retaining exactly 1 record despite 5-6 retrieved.
  `--max-chars 40000` still kept 1 on q5 — raising the ceiling alone does not fix it.

Fix: clip each record text to an equal share of the remaining budget when more
records follow. After (live):

| Query | Records before | Records after | Notes |
|---|---|---|---|
| q2 exact repo | wrong repo possible (set C) | 6, correct repo first | strict identity OK |
| q4 versioned docs | 1 (GitHub landing) | 5 incl. `@sinclair/typebox@0.28.15` pinned d.ts | typebox.org still HTTP-errors |
| q5 comparison | 1 | 5, omittedRecords 5→1 | ≥2 independent sources OK |
| q7 conflicting | 1 | 4 | strict FAIL: counts not preserved in retained texts |

Benchmark command: 10/10 internal expectations, 4-6 records/positive query (was 1).
Trade-off: fair-share thins per-record text at the default budget (diversity up,
depth down). Open: PDS09-C intent ranking (q4 still ranks repo landing first),
PDS09-D sufficiency semantics, cumulative-profile measurement (4/10/20MB).

## 3. Operator policy precedence (deny-wins)

`resolveAllowHostedKeyless` (bin/budget.mjs), shared by CLI and extension:

| env | settings | result |
|---|---|---|
| unset | unset | false |
| `1` | unset/true | true |
| unset | true | true |
| `1` | **false** | **false** (deny wins; previously true) |
| `0`/`false` | true | **false** (deny wins; previously true) |
| invalid (`yes`, `"true"` string) | any | treated as unset (fail-closed unless other layer enables) |
| CLI `--allow-hosted-keyless` | explicit false in either layer | false |

Malformed/missing settings file → `{}` (fail-closed). Tool arguments cannot reach
the resolver. Ceilings keep env-over-settings precedence (both operator-owned;
hard caps still apply to arguments). Tests isolate `PI_CODING_AGENT_DIR` so the
operator's real opt-in cannot leak into assertions.

## 4. Verification

- `npm test`: 104/104 PASS (baseline had 1 pre-existing failure, fixed).
- GGA: passed on hooked commits (one failover after ChatGPT quota).
- CI (PR #37): see PR checks.
- NOT RUN: headless-parent matrix; installed-package session (package not
  installed in this environment); macOS (no runner/results yet).
- PDS-16 release readiness: still blocked (q7 strict, intent ranking,
  role-only propagation upstream layering).
