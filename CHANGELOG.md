# Changelog

All notable changes to pi-data-search are documented here. The format follows
Keep a Changelog; versions follow SemVer. The publish workflow
(`.github/workflows/publish.yml`) extracts the section matching the pushed
tag (`v<version>` must equal `package.json` version).

## [Unreleased]

### Fixed

- Duplicate extension loads are eliminated instead of reconciled. Pi 1.10
  loads project `.pi/extensions` before user-scope packages, fails the
  second copy's load with three tool conflicts, and does not expose the
  tool registry while extensions load, so no in-extension yield can run
  (the earlier sourceInfo yield was inert and is removed). The
  project-local shim and duplicate extension selectors are removed: one
  installed copy owns the tools, and invalid mixed installations keep
  Pi's duplicate-tool diagnostic.
- `bin` target normalized (no `./` prefix) so npm no longer
  auto-corrects the entry at publish time.

## [1.0.1] - 2026-12-13

First release published automatically via GitHub Actions Trusted
Publishing (OIDC, no npm token). No functional changes since 1.0.0;
1.0.0 was published manually to bootstrap the trusted-publisher
connection.

## [1.0.0] - 2026-12-13

First stable release. Native Pi research extension plus zero-dependency Node
evidence helper, routing contract v1.

### Added

- Native Pi extension (`extensions/research.ts`) registering `research_search`,
  `research_read`, `research_status` with operator policy resolved deny-wins
  across env and settings file (CLI and extension share one resolver).
- Query discovery via DonSeTch (opt-in, `RESEARCH_ALLOW_HOSTED_KEYLESS` /
  settings) feeding bounded retrieval; `--query`/`search` subcommand.
- Global budget: deadline, logical attempts, cumulative response bytes, single
  final serialization budget (discovery metadata included, omitted candidates
  accounted).
- Intent ranking: exact `owner/repo` slug, query version string, docs
  host/path signals; stable ordering, no signals = discovery order.
- Fair-share record clipping (equal share of remaining text budget) plus
  numbers-preserving appendix on clip.
- Sufficiency verdict (`sufficient|partial|insufficient` + reasons), omitted
  only when a tiny budget cannot afford the envelope.
- Bounded worker pool in `collect()` (`options.concurrency`, default 1 =
  sequential contract-identical; indexed outcomes preserve record/failure order).
- Status/doctor/providers operator commands; benchmark corpus runner.

### Fixed

- Cold-start: removed process-global duplicate-load guard (Pi 1.10 merges
  extension tools first-wins; the guard suppressed registration across sessions
  and poisoned retries). Child propagation verified with selector + explicit
  tool naming at the call site (10/10 fresh-child probes + headless `pi -p`).
- macOS CI: pinned-address connect may time out instead of refusing; test
  accepts both outcomes (security assert unchanged).

### Known limitations

- q7 conflicting star counts: both citations retained with explicit `partial`
  sufficiency, but GitHub extraction returns JS-shell nav text without counts.
- Role-only child propagation depends on upstream trust/layering; the
  deterministic path is explicit extension selector + tool names at the call site.
- Parallel collect defaults stay sequential until live provider quota evidence
  (T02) exists.
