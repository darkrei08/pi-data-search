# Wave 5 — session results and propagation acceptance

> Historical record (2026-12-13). The shim-based propagation described here is superseded by the single-install contract: exactly one installed pi-data-search copy owns the research tools per session (see README "Consumer surface" and `docs/release-checklist.md`).

Record of the multi-session Wave 5 close-out (2026-12-13): an independent
consultant session (`cliproxyapi/gpt-6.1-terra:medium`, Herdr pane
`terra-consult`) dialoguing with the master session via the
pi-herdr-orchestration mailbox (run `wave5-consult-20261213`), plus the
live propagation captures that followed its reproduction design. The
consultant analysis is appended verbatim at the end of this file.

## Refined diagnosis (supersedes the initial #18 framing)

Three outer layers, none in the workflow core ceiling
(`reachableTools` already unions `codemode`/`deferred` tools from
`getAllTools()`):

1. **Registration discovery (this repo, fixed in PR #35):** repo sessions
   discover `.pi/extensions/*`; installed packages use
   `package.json` `pi.extensions`. Both firing caused duplicate-tool
   conflicts and no live registration. Historical fix (superseded): shim
   restored + `Symbol.for` duplicate-load guard. Both were later removed:
   the guard suppressed registration across sessions, and the shim as a
   second configured copy aborts the session (single-install contract).
2. **Live identity preflight (pi-herdr-orchestration):** exact-string
   match of the extension selector against live capabilities. In repo
   sessions the live identity is the shim path; the canonical path is
   rejected fail-closed. Correct once the selector uses the live
   identity for the context.
3. **Operator env propagation (pi-herdr-orchestration#356):** Herdr
   transport child panes are fresh processes without parent env.
   Verified: parent process `/proc/<pid>/environ` had
   `RESEARCH_ALLOW_HOSTED_KEYLESS=1` and the parent's own
   `research_status` reported `allowHostedKeyless:true`; the workflow
   child reported `false`. Fix in PR #35: policy also read directly
   from the operator settings file
   (`extensionSettings["pi-data-search"]`), reached by every transport
   and not widenable by call-supplied settings or tool arguments.

Upstream coverage: pi-extensible-workflows PR #19 (merged `f1b6635`)
adds `getAllTools` test support and a deferred-propagation regression.

## Live captures (dummy deferred tool + registry snapshots)

| Parent | `wave5_dummy_probe` | research_* in getAllTools | research_* active |
| --- | --- | --- | --- |
| Headless `-p`, explicit `-e` | deferred, inactive (expected) | direct | yes |
| Herdr interactive, no shim loaded | deferred, inactive | **absent** | no |
| Herdr interactive, shim+guard | deferred, inactive | direct | yes |

## Acceptance runs (normal PiWorkflow researcher, herdr transport)

| Run | Parent live state | Child research_* | Outcome |
| --- | --- | --- | --- |
| `90ed7556` | shim selector, default policy | present, callable | `research_status` split bundle; search `NO_SEARCH_PROVIDER` fail-closed; edit/write/bash absent |
| `b734d7f8` | env opt-in on parent only | present | child policy `allowHostedKeyless:false` (env not propagated) |
| `b6c27e87` | settings-file opt-in | present, callable | status `configured`; search **complete**, record `https://nodejs.org/en/blog/release/v22.0.0`; edit/write/bash absent |

## Consultant conclusions adopted

- Guide: fix the generic boundary; workarounds are diagnostics only,
  never a permanent headless boundary.
- Conclude: corpus queries 5 and 7 recorded one record each in set A,
  so the table expectations (>=2 independent records; both conflicting
  citations) are **unmet**, not merely unverified; set A raw bundles
  were not persisted (`attempts: null` in `benchmark-results.json`).
  Sets B/C and a raw-bundle set A rerun are tracked in #20.
- Risks: deferred registration is not authorization; benchmark
  predicates must match the claims made from them; evidence must bind
  exact commit/runtime/config.

---

## Appendix — consultant analysis (verbatim)

# Wave 5 consultation

## GUIDE

**Verdict:** Fix the generic upstream capability boundary (a). An operator workaround (b) is only a temporary, explicitly proven diagnostic; current startup attempts are inconsistent and do not establish one. Do not declare the headless boundary permanent (c).

1. First, reproduce issue `darkrei08/pi-extensible-workflows#18` with a minimal, local, no-network extension that registers a uniquely named deferred tool. Capture the parent's live registry, active list, child selectors and actual child invocation in normal and headless startup modes. Distinguish tool registration, activation, authorization and extension ownership before choosing an API; do not assume the entire deferred registry is authorized.
2. In `pi-extensible-workflows`, trace capability capture and policy in `packages/core/src/agent-execution.ts`: `authorizedResources`, `validatePreparedConfiguration`, `prepareAgentSetup`, and the configuration/recovery path. Trace the upstream parent runtime adapter and child extension loader as well. Test surfaces include `packages/core/test/agent-execution.test.ts`, `agent-preparation.test.ts`, and `resource-parity.test.ts`. Exact adapter changes depend on the verified reproduction.
3. Implement a generic, live, provenance-aware registered-tool capability view, intersected with parent authority, effective extension selection, project trust and role/tool exclusions. A registered-but-excluded extension must not confer its tools. Preserve explicit failure for unavailable or ambiguous identities; do not widen researcher access, special-case pi-data-search, or treat installed paths as live authority.
4. Add regressions covering: authorized deferred tool reaches and runs in child; excluded extension's tool cannot appear or run; explicitly denied tools including bash/edit/write remain denied even through hooks; genuinely missing extension/tool fails explicitly; duplicate tool/extension identities fail deterministically; persisted resume/retry revalidates current authorization, including removed or revoked extensions. Exercise both normal and headless parent setup, with the actual child loader rather than a mock alone.
5. After upstream verification and authorized integration, run a real normal PiWorkflow researcher with `research_search`/`research_read`/`research_status`, absent optional credentials, an approved zero-paid fallback, recorded provenance/attempts/resource use, and proof that mutation tools remain unavailable. Keep PDS-08 open until its acceptance criteria are met; do not use a shim to manufacture the result.

## CONCLUDE

**Verdict:** Wave 5 cannot be claimed fully accepted against its existing propagation and corpus scope yet. The shipped hardening can be reported as delivered independently; closure of a reduced, explicitly partial wave requires the operator to accept the reduced scope.

1. Preserve the set A raw per-query bundles or repeat only the necessary approved zero-paid queries. The checked-in `docs/benchmark-results.json` contains counts and status, not citation identities or attempt values (`attempts: null`), so it cannot prove the table's source, provenance, freshness or conflict assertions. The prior 10/10 is the weaker encoded benchmark only.
2. Query 5 and query 7 each record **one** result in set A, so the recorded run does not meet the table's respectively two-independent-record and two-conflicting-citation requirements; do not call these merely unknown. Check actual bundles and rerun if necessary; other unobserved table assertions remain unverified. For each query record expected versus observed status, citations and source domains, title/URL checks, date/freshness, attempts when available, duplicates, elapsed/bytes and zero paid usage. Cross-check GitHub state using `gh`.
3. Run comparable set B (real Pi Agent) and set C (normal PiWorkflow researcher after the upstream fix) against the defined corpus, or document individual skipped/blocked cases. Record the same configuration, exact versions, policy/ceilings, results and explicit acceptance outcomes, plus cancellation and no-provider behavior. Do not imply B is technically blocked solely by a C propagation defect without independently checking its prerequisites.
4. Closeable now: the merged hardening PR and the factual report of set A's encoded checks, subject to normal issue-specific acceptance verification. Open: `pi-data-search#19` PDS-08, `pi-extensible-workflows#18`, corpus-specific unmet/unverified criteria, and `data-research-stack#59` parity. Do not imply PDS-12 parity or full Wave 5 acceptance from ticket filing alone. No release or main promotion without operator authorization.

## RISKS

1. **Authority escalation:** deferred registration is not permission. Bind tools to selected, trusted extension identities, retain all ceilings and denies, and revalidate on resume; avoid arbitrary plugin code as capability discovery.
2. **Benchmark inflation:** 10/10 checks a weaker predicate; 8/8 live source queries were partial, and queries 5 and 7 each had only one record. Missing raw citations and null attempts limit auditability; zero-paid is a reported configuration, not independently metered here.
3. **Identity collisions:** duplicate extension paths, aliases/symlinks and duplicate tool names can cause wrong ownership or double registration. Canonicalize carefully, reject ambiguity, and test exclusion across aliases without weakening trust.
4. **Provider and security boundaries:** do not invoke paid or exhausted routes. Verify hosted-keyless opt-in separately from credentials; preserve DNS pinning, redirect/private-address checks and terminal gated responses. Companion parity issue #59 remains a security boundary, not a documentation-only gap.
5. **Evidence lineage:** current consultation worktree is `docs/benchmark-corpus` at `9d32ac4`, not the cited merged dev commit `9eeeb18`; bind future evidence to exact commit, runtime package, configuration and saved artifacts. This consultation did not rerun live providers or tests.

## REPRO DESIGN

1. In a temporary directory, create `dummy.ts` with no network or filesystem operations:
```ts
import { Type } from "@sinclair/typebox";
export default function (pi) {
  pi.registerTool({
    name: "wave5_dummy_probe", label: "Wave 5 dummy probe",
    description: "Return a fixed marker for deferred-tool propagation testing",
    exposure: "deferred", parameters: Type.Object({}),
    async execute() { return { content: [{ type: "text", text: "WAVE5_OK" }], details: {} }; }
  });
}
```
2. In an isolated test harness, load that exact extension as trusted in a normal interactive parent and a fresh headless parent. Use identical explicit parent authority, role selectors and child extension path; record Pi/PEW versions, exact flags, canonical extension path and trust/policy. Disable network access and use a local stub transport/model for deterministic child execution. Do not modify the installed software or repository.
3. For each parent capture `pi.getAllTools()` metadata (name, exposure, sourceInfo), `pi.getActiveTools()`, the actual `root.tools`, `options.effectiveTools`, parent and computed `capabilities.tools/extensions`, effective role/tool denies, prepared child tools, `resourceSelectors.extensions`, child registry and `tool_search`/invocation result. Capture timestamps after registration and before dispatch; use the actual path through dispatch, not `prepareAgentSetupForInspection` alone. Record errors verbatim.
4. **Registration:** absent from `getAllTools()` after extension load means registration/load failure; present with `exposure=deferred` and absent from active tools is expected, not failure. **Activation:** `tool_search` should discover and activate an authorized deferred tool; a parent-only activation test separates discovery/activation failure from child propagation.
5. **Authorization/propagation:** with explicit authorization and extension selected, child discovery and invocation must return `WAVE5_OK`; registered in parent but missing from computed capabilities or denied as `UNKNOWN_TOOL` identifies a capability-boundary failure. Capability present but absent in child registry identifies selection/loader failure; present in child registry but undiscoverable or uncallable identifies exposure/activation failure. Repeat with explicit deny and excluded extension: neither may expose or invoke the tool. Missing extension must fail explicitly. Compare normal/headless captures instead of assuming they are equivalent.
