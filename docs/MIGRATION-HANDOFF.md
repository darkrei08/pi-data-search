# Migration handoff — pi-data-search

Written during the 2026-12-16 emergency consolidation: the development server is being
replaced. This document is the authoritative record of what was preserved, what is verified,
and what a new server must do to resume development.

Repository-owned facts only. Nothing here depends on a local Engram database, a live Pi
session, or terminal history.

## 1. Repository identity

| Item | Value |
| --- | --- |
| Remote | `https://github.com/darkrei08/pi-data-search.git` |
| Owner | `darkrei08` |
| Default branch | `main` |
| Integration branch | `dev` (all feature work integrates here) |
| Package | `pi-data-search` on npm (published `1.0.1`) |
| Runtime dependencies | none |
| Submodules | none |
| Git LFS | none |

## 2. Ref state at handoff

| Ref | Commit | Notes |
| --- | --- | --- |
| `origin/dev` | `f61fc52289fc21504977fb80a8cf6d90ff4e5e36` | Integration baseline at audit time: merge of PR #49 on top of `6be4337`. Run `git rev-parse origin/dev` for the head at read time. |
| `origin/main` | `ab1052b66869d15f8ff5aafcce7807c79204be60` | Release `v1.0.1`; ancestor of `dev` (0 commits on main missing from dev) |
| `v1.0.0` | `4d8c142d98b78f3684e85852c2c8d4a73fa56ade` | Released |
| `v1.0.1` | `ab1052b66869d15f8ff5aafcce7807c79204be60` | Released, first trusted-publishing release |
| `origin/evosearch` | `44d6212f5b0c305ac4feb61c0d8b0f484de5ceaf` | Historical lineage that contains the standalone bootstrap commits |

`dev` is 12 commits ahead of `main` and 0 behind: everything released is inside `dev`. The last two
are the consolidation itself (`a3049f1` the handoff docs, `f61fc52` its merge commit).

## 3. Preservation inventory

- Unpushed commits in this repository: **0**. Every local commit is reachable from an
  `origin/*` ref.
- Stashes: **none**.
- Submodules, Git LFS objects: **none**.
- 18 working trees existed on the old host: the primary clone, 14 under
  `~/.herdr/worktrees/pi-data-search/`, 3 under `.worktrees/`, plus one transient reviewer
  view under `.git/gentle-ai/candidate-views/`. All 18 were clean
  (`git status --porcelain` empty) at audit time, so no work existed only as an uncommitted
  modification.
- Reflog scan: no recoverable commit outside refs worth copying; the only unreferenced
  worktree was `.git/gentle-ai/candidate-views/…`, a transient reviewer sandbox.

Valuable work that is *not* merged into `dev` is preserved on the recovery branches below.

## 4. Recovery branches (preserved, deliberately unmerged)

| Branch | Commit | Workstream | Why it is not in `dev` |
| --- | --- | --- | --- |
| `prestaged/recovery/fast-anything-integration-20261216-163604` | `3edd370` | Read-only `fast-anything` wrapper: `skills/reusable-data-search/bin/fast-anything.mjs`, tests, `docs/fast-anything.md`, task file (423 lines) | Built on the pre-rename path `skills/reusable-data-search/`. Needs a path migration to `skills/pi-data-search/` and a review before it can integrate. Content is absent from `dev` (`git grep fast-anything origin/dev` → none). |
| `prestaged/recovery/provider-routing-20261216-163604` | `d8d761e` | Provider routing contract snapshot | Its substance reached `dev` by another route: `odd/tasks/provider-routing.md` is in `dev` with paths updated to `skills/pi-data-search`. Kept as the original standalone evidence. |
| `prestaged/recovery/standalone-docs-20261216-163604` | `dcef6e3` | `CONTRIBUTING.md`, `.gitattributes` (LF normalisation) | `dev` never received these two files. The rest of that lineage is older than `dev`. |
| `prestaged/recovery/pi-data-search--20261216-154200` | `dcef6e3` | Same content, preserved by the earlier 2026-12-16 pass | Duplicate safety copy. |

Local-only branch names that pointed at already-pushed commits were left in place
(`silver-valley-71bf`, `worktree/brave-meadow-66e8`, `worktree/dev`, `worktree/emergency` —
all `dcef6e3`). Nothing was deleted, reset, force-pushed, or cleaned.

## 5. Issue and pull request reconciliation

Open pull requests: **none**. Merged into `dev`/`main` most recently: PR #48 (v1.0.0),
#46 (macOS CI leg), #45 (PDS09-D sufficiency), #44, #43, #42, #41.

| Issue | State | Reality |
| --- | --- | --- |
| #12 | open (`wayfinder:map`) | Map of the functional research engine. Stays open while the tickets below are open. |
| #26 PDS-16 | open (`wayfinder:task`) | Release-readiness gate. Suite and installation verification are green; `main` promotion and release remain an explicit human gate, so the issue stays open. |
| #38 PDS-17 | open | The install/expose surface now exists on `dev` (`package.json` `pi.extensions` → `./extensions/research.ts`, npm `1.0.1`, `bin` on PATH after install). What remains is consumer-side verification in APEL Discover, which fails closed before evidence shaping. |
| #20 PDS-09 | open (`wayfinder:research`) | Benchmark research record; no code blocker for migration. |
| #10 | open (`wayfinder:task`, `enhancement`) | Parallel `collect()`; the bounded worker pool shipped in PR #41, the wider parallelisation gate is still on live quota evidence. |

No issue was closed: acceptance criteria for #26, #38, #20 and #10 are not met.

## 6. Verification evidence (2026-12-16)

| Gate | Command | Result |
| --- | --- | --- |
| Syntax, helper bins | `node --check skills/pi-data-search/bin/{search,budget,discovery,security}.mjs` | PASS |
| Syntax, extension | `node --experimental-strip-types --check extensions/research.ts` | PASS |
| Test suite | `npm test` (`node --test --test-timeout=30000 "tests/*.test.mjs"`) | PASS — 109 tests, 109 pass, 0 fail, 20.0 s |
| Package contents | `npm pack --dry-run` | PASS — 29 files, 175.9 kB |
| CI on `dev` head `6be4337` | GitHub Actions `CI` | success — ubuntu 22, ubuntu 24, windows 22, macos 22 |
| CI on the consolidation PR #49 (`a3049f1`) | GitHub Actions `CI` (pull_request event) | success — all four legs, macOS in 24 s |
| CI on `dev` head `f61fc52` (push event) | GitHub Actions `CI` | BLOCKED — ubuntu 22, ubuntu 24, windows 22 pass; the macOS leg is cancelled by GitHub after 15 min with no failing step. The same commit's macOS leg passed under the pull_request event. Push-triggered macOS legs were cancelled the same way on the earlier `dev` push run. Infrastructure condition, not a code failure. |
| Secret scan | pattern scan of the three published recovery diffs; tracked-file scan for `.env`/keys/`*.pem` | clean |
| Lockfile | no lockfile in the repository; no runtime dependencies | NOT APPLICABLE |

Not run on the old host: container matrix across Linux distributions, Windows path execution
beyond the CI leg, and any publish to npm or deploy. Nothing was merged to `main`, tagged, or
published during this pass.

The Guardian Angel pre-commit gate is installed locally and requires `AGENTS.md` in the
repository root, which this repository keeps untracked through `.git/info/exclude`. Its
configured reviewer provider (`kilo:cliproxyapi/go/deepseek-v4-pro:high`) is over its monthly
quota on the old host, so commits used the supported `GGA_PROVIDER` override with
`kilo:cliproxyapi/deepseek/deepseek-v4.1-flash`; the review passed. A new host needs an
operational reviewer provider before its hook can run.

## 7. New server requirements

Toolchain:

- Node.js **>= 22** (`engines.node`); CI covers 22 and 24. Old host ran `22.23.4`.
- npm for `npm install`/`npm pack`. Bun is not required by this repository.
- Peer dependencies, installed by the host Pi setup, not by this repo:
  `@earendil-works/pi-coding-agent ^1.10.0`, `typebox ^1.3.0`.

Install paths, as documented in `README.md`:

```bash
git clone https://github.com/darkrei08/pi-data-search.git
cd pi-data-search
ln -sfn "$PWD/skills/pi-data-search" ~/.pi/agent/skills/pi-data-search   # skill
npm install                                                             # or npm i -g .
```

The package also registers the Pi extension `./extensions/research.ts` through
`package.json` `"pi": { "extensions": [...] }`. Exactly one copy may be configured per
session: never add a project-local shim next to the installed package, Pi aborts the second
copy's load.

Environment variable names referenced by the code (names only, no values):

- `DATA_SEARCH_REF` — pins a repository reference for install/migration checks.
- `PI_CODING_AGENT_DIR` — Pi config root, used by the extension.
- `PI_DATA_SEARCH_MIGRATE_PROJECTS` — projects eligible for the shim migration.
- `CRAWL4AI_API_TOKEN` — optional, only when a Crawl4AI endpoint is configured.

External services are operator configuration, not repository requirements: Crawl4AI
endpoint, Firecrawl MCP, BrowserOS (authenticated sessions require explicit human
authorisation). The old host ran the Firecrawl MCP container and a BrowserOS instance on
`127.0.0.1:9010`; neither is needed to build, test, or install this repository.

## 8. Resume on the new host

```bash
gh repo clone darkrei08/pi-data-search      # or git clone https://github.com/darkrei08/pi-data-search.git
cd pi-data-search
git switch dev && git pull --ff-only
npm test
node --experimental-strip-types --check extensions/research.ts
npm pack --dry-run
```

Branch model: start work on `dev`, branch from `dev`, merge into `dev`; `main` receives
release merges only.

## 9. Remaining risks

- `fast-anything` work is preserved but not integrated; it will not appear in a new clone's
  `dev` until someone migrates its paths and reviews it.
- `CONTRIBUTING.md` and `.gitattributes` are not on `dev`; they live only on the recovery
  branches listed above.
- Issue #38 cannot be closed from this repository alone: the remaining evidence has to come
  from the APEL consumer.
- Nothing in this repository depends on a path that only exists on the old host; the audit
  found no machine-specific absolute path in the `dev` tree.
- The old host still holds other repositories with unpushed work. Those are outside this
  repository's scope and need their own preservation pass; this repository's audit cannot
  vouch for them.

## 10. Next action

Migrate `prestaged/recovery/fast-anything-integration-20261216-163604` onto
`skills/pi-data-search/`, run `npm test`, and open a PR into `dev`. It is the only valuable
unmerged implementation in this repository.
