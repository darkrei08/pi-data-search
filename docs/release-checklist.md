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
| Mixed copies (shim + npm package) | FAIL, fixed by removing the duplicate | Measured 2026-12-14 on Pi 1.10.0 with real copies, trusted project: project `.pi/extensions` loads **before** user-scope packages, so the second copy always fails with three tool conflicts (`research_search`/`read`/`status`) and the session aborts; two copies inside one settings batch conflict as well (1.0.2 vs 1.0.1 measured). The tool registry is not readable during extension loading, so no in-extension yield can run — the earlier sourceInfo yield was inert and is removed. Remedy: project-local shim and duplicate extension selectors deleted; fresh sessions load one owner with 0 conflicts (verified in this worktree and with the RC tarball in isolated `--agent-dir` fixtures) |
| Invalid mixed installation | Pi diagnostic preserved | Deliberately configuring two copies fails the second copy's load with three conflicts — the desired explicit signal; no guard suppresses unrelated owners |
| pi-dotenv canonical pin | PASS | PR #24 merged (DATA_SEARCH_REF=ab1052b=v1.0.1 gitHead); sync note PR #25 open — the generated project shim must be dropped as well, it duplicates the installed package |
| APEL Discover fresh live run | NOT RUN | parent Pi runtime stale: workflow/subagent dispatch refuses to launch children; adapter tests 11/11; historical LIVE PASS 2026-12-13 |
| Independent delegated review | CHANGES NEEDED, findings resolved | reviewer `baseDir` claim refuted by measurement (package root); the same-version/different-code ambiguity is confirmed and closed by the single-install rule (109/109 green after the change) |

**v1.0.2 verdict: READY FOR RELEASE (code, tests, install topology verified) — release itself still BLOCKED on operator gates:** (1) relaunch the parent pane with bare `pi` to run the APEL Discover acceptance (dispatch refuses children from the stale runtime); (2) explicit authorization to merge `dev` into `main`, tag and publish. No tag, merge or publish has been performed.

Release step (when authorized): bump version + CHANGELOG section on main,
tag `vX.Y.Z` (Trusted Publishing), then bump `DATA_SEARCH_REF` in
pi-dotenv `setup_env.sh` to the release commit (drift check:
`npm view pi-data-search@latest gitHead`).

## Next actions (ranked)

1. APEL Discover live run (PDS-17 #38) once the parent pane is relaunched with bare `pi`: dispatch is the only blocked gate.
2. pi-dotenv: audit found no shim generation in `setup_env.sh` (only the canonical skill pin); a bounded migration (`agents/migrate-pi-data-search-shim.sh`, opt-in via `PI_DATA_SEARCH_MIGRATE_PROJECTS`) moves byte-identical legacy shims aside as backups. Keep `DATA_SEARCH_REF` as the pin record only.
3. Post-release sync: `npm view pi-data-search@latest version gitHead` must equal `DATA_SEARCH_REF`; then re-verify a fresh session registers one research tool set.
4. PDS-09 research quality (sufficiency semantics) and PDS-11 concurrency stay separate from release work.
