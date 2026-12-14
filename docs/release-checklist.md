# Release checklist (PDS-16, #26)

Date: 2026-12-13. Integration branch: `dev` (merge target only; `main`
promotion remains a separate gate). PDS-15 (#25) closed — this gate is unblocked.

## Regression & review evidence

| Check | Result | Evidence |
|---|---|---|
| Unit/integration suite (local, Node 22) | PASS 106/106 | `npm test` on dev head |
| CI ubuntu-latest Node 22 | PASS | GitHub Actions `test` matrix |
| CI ubuntu-latest Node 24 | PASS | GitHub Actions `test` matrix |
| CI windows-latest Node 22 | PASS | GitHub Actions `test` matrix |
| CI macos-latest Node 22 | PASS | GitHub Actions `test` matrix (pinned-connect TIMEOUT accepted, see PR #46) |
| GGA review (pre-commit, per commit) | PASS | hook output on merged commits (failover noted where reviewer quota hit) |
| Delegated researcher acceptance (real search) | PASS | Wave 6 run 569930b7: 10/10 cold probes + `research_search` complete, edit/write/bash absent |
| Install surface (pack contents + unpacked layout) | PASS (layout) / PASS (pnpm mutating install, temp prefix) | PDS-17 tarball verified; pnpm install from tarball produced working bin (`status --json` from installed tree); pnpm exit 1 only from ignored transitive builds (ERR_PNPM_IGNORED_BUILDS) |
| Benchmark corpus strict (q1-q8) | PARTIAL | q2/q4 order improved (fair-share + intent ranking); q7 citations axis PASS (both citations, explicit partial), counts axis NOT VERIFIED (GitHub extraction returns JS-shell nav text without star counts) |
| Sufficiency semantics (PDS09-D) | PASS | `sufficiency` verdict + reasons in bundle since #45; omitted only when unaffordable at tiny budgets |
| Role-only propagation (no call-site selectors) | NOT VERIFIED | pi-ext-roles project layer gated by session trust snapshot in headless sessions; deterministic path = explicit selector + tools at call site |
| Headless `pi -p` parent run | PASS | Clean agent dir (auth/models linked, empty settings, no third-party extensions): real `research_status` JSON, exit 0, deny-wins default (discovery blocked_by_policy) |
| macOS | PASS | macos-latest Node 22 leg green since #46 |
| Live provider quota under parallel collect | NOT RUN | T02 gate (Docker not authorised); pool ships sequential-default |

## Verdict

**READY for `main` as v1.0.0 (release merge dev->main, tag `v1.0.0`), with documented known limitations.**

Resolved since first checklist: PDS09-D sufficiency shipped (#45); macOS leg green (#46); headless `pi -p` verified in clean agent dir; pnpm mutating install verified from tarball.

Known limitations (non-blocking, tracked):
1. q7 counts axis NOT VERIFIED — GitHub extraction lacks star counts (JS shell); citations + explicit partial verdict carry the signal (#20).
2. Role-only child propagation depends on upstream trust/layering; deterministic call-site recipe (selector + tools by name) verified incl. headless.
3. Parallel collect stays sequential-default until live quota evidence (T02/#10).

## v1.0.2 pre-release stabilization (2026-12-14, dev e9ce849)

No tag/release until operator authorization. Gates:

| Check | Result | Evidence |
|---|---|---|
| Suite (local Node 22) | PASS 109/109 | includes duplicate-load ownership tests |
| GGA per commit | PASS | hooks on f002187/21e2798/82be2c5/e9ce849 |
| npm pkg fix / pack | PASS | bin entry stable under `npm pkg fix`; tarball builds from dev |
| Clean tarball install smoke | PASS | pnpm add tarball (temp consumer): bin resolves, `status --json` exit 0 |
| Mixed copies (shim + npm package) | PARTIAL | Pi dedupes same-name packages before registration (global wins, verified with probe tarballs E5/E7/E8). Cross-copy extension conflicts: second copy yields only with same-package same-version evidence (sourceInfo baseDir manifest); otherwise Pi diagnostic stands. Old published 1.0.1 copy has no yield — shim-first sessions still fail until this fix ships |
| pi-dotenv canonical pin | PASS | PR #24 merged (DATA_SEARCH_REF=ab1052b=v1.0.1 gitHead); sync note PR #25 open |
| APEL Discover fresh live run | NOT RUN | parent Pi runtime stale (restart via bare `pi` required); adapter tests 11/11 in pi-product-engineering; historical LIVE PASS 2026-12-13 in capability matrix |
| Independent delegated review | NOT RUN | workflow/subagent dispatch blocked by stale parent runtime |

Release step (when authorized): bump version + CHANGELOG section on main,
tag `vX.Y.Z` (Trusted Publishing), then bump `DATA_SEARCH_REF` in
pi-dotenv `setup_env.sh` to the release commit (drift check:
`npm view pi-data-search@latest gitHead`).

## Next actions (ranked)

1. PDS09-D: sufficiency verdict from records/failures/omitted signals.
2. q7: preserve conflicting counts (per-record count/fact extraction or count-preserving retention).
3. macOS CI leg + one headless-parent run in a clean environment.
4. Mutating install verification in an environment where the package manager allows it.
