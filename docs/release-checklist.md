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
| GGA review (pre-commit, per commit) | PASS | hook output on merged commits (failover noted where reviewer quota hit) |
| Delegated researcher acceptance (real search) | PASS | Wave 6 run 569930b7: 10/10 cold probes + `research_search` complete, edit/write/bash absent |
| Install surface (pack contents + unpacked layout) | PASS (layout) / NOT RUN (mutating install) | PDS-17: tarball verified, `status --json` from unpacked layout; package-manager install blocked by local supply-chain policy |
| Benchmark corpus strict (q1-q8) | PARTIAL | q2/q4 order improved (fair-share + intent ranking); q7 strict still FAIL (conflicting counts not preserved in retained texts) |
| Sufficiency semantics (PDS09-D) | NOT DONE | No sufficiency verdict layer yet; `omittedRecords` is the only signal |
| Role-only propagation (no call-site selectors) | NOT VERIFIED | pi-ext-roles project layer gated by session trust snapshot in headless sessions; deterministic path = explicit selector + tools at call site |
| Headless `pi -p` parent matrix | NOT RUN | Blocked by unrelated stale-extension errors in this environment |
| macOS | NOT RUN | No runner/results yet |
| Live provider quota under parallel collect | NOT RUN | T02 gate (Docker not authorised); pool ships sequential-default |

## Verdict

**NOT READY for `main`/release. Ready to remain on `dev`.**

Blockers, in order:
1. q7 strict benchmark failure (conflicting-evidence preservation) — PDS-09.
2. PDS09-D sufficiency semantics absent.
3. Role-only child propagation depends on upstream trust/layering (call-site recipe verified instead).
4. macOS + headless-parent matrices never run.

## Next actions (ranked)

1. PDS09-D: sufficiency verdict from records/failures/omitted signals.
2. q7: preserve conflicting counts (per-record count/fact extraction or count-preserving retention).
3. macOS CI leg + one headless-parent run in a clean environment.
4. Mutating install verification in an environment where the package manager allows it.
