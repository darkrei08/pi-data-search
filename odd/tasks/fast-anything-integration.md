# fast-anything read-only bridge
Work log for adding a bounded, allowlisted local bridge to the `fast-anything` CLI.

## Specs

1. **S1**: "Add a minimal read-only wrapper exposing only `doctor`, `scan`, and `list-candidates`; reject every other fast-anything subcommand before spawning a process."
2. **S2**: "Delegate with an argv array and `shell: false`; never interpolate a command string and never print credentials."
3. **S3**: "Bound the report: capped captured output (`--max-chars`) with `truncated`/`omitted`, capped candidate count (`--max-results`), and a child timeout (`--timeout-ms`)."
4. **S4**: "Add focused tests for the allowlist, argv shape, exit-code propagation, output bounding, and candidate ranking/bounding, plus a package script."
5. **S5**: "Document the bridge, ignore local `.fast/` state, and record a dated real scan with exact commands and exits. No port, verify, enable, disable, bench, or provider call."

## Allowlist rationale

Only commands inspected as deterministic and local are delegated. `doctor` reads toolchain and agent versions; `scan` profiles an explicitly passed local command and writes only inside `.fast/`; `list-candidates` reads `<dir>/.fast/state.json` without spawning anything. `port`, `verify`, `enable`, `disable`, `bench`, `build`, `go`, and `mcp` mutate the target application or start a server, so they are refused.

## Tasks

- T1 (S1-S3): `skills/reusable-data-search/bin/fast-anything.mjs`, read-only bridge with allowlist, `spawn` argv, `shell: false`, timeout, and bounded JSON report. Not committed.
- T2 (S4): `tests/fast-anything.test.mjs` and `test`/`test:fast-anything` scripts in `package.json`. Not committed.
- T3 (S5): `docs/fast-anything.md`, README pointer, SKILL.md reference, and root `.gitignore` with `.fast/`. Not committed.

## Log

L1: 2026-11-22: Inspected the installed `@el4cteo/fast-anything` 0.7.0 CLI (`--help`, `doctor --help`, `scan --help`, `status --help`, binary strings). It has no `list-candidates` subcommand: `status` prints last scan and ports, and the ranked candidates live in `.fast/state.json` (`hotspots[]` with `id`, `share`, `score`, `portability`, `ncalls`, `blockers`, `warnings`). Allowlist therefore maps `list-candidates` to a pure read of that file and delegates only `doctor` and `scan`.

L2: 2026-11-22: `fast-anything doctor` in a scratch project passed for cargo 1.88.0, python 3.13.5, node 22.23.4, go 1.24.4, php 8.5.0, clang 14.2.0, bun 1.4.4, claude 2.1.310, codex 0.164.0; `java` 21 is too old for fast-anything and `ruby`, `dotnet`, `deno` are absent. No network or provider credentials are read by `doctor`.

L3: 2026-11-22: Real wrapper scan of a throwaway Python fixture (`add`, `slow_sum`, 200,000 calls) wrote `.fast/{state.json,profile.json,job-profile.json,runner.py,.gitignore}` and ranked `app.py:slow_sum` first. `list-candidates` then reported both candidates from that state.

L4: 2026-11-22: Found and fixed a false-truncation bug while running the wrapper for real: captured output was measured in Buffer bytes but stored in characters, so multi-byte `✓`/`⚡` output reported `truncated: true` with `omitted: 27` under the default cap. The streams now decode utf8 before measuring, with a regression test.

## Evidence

Host: Linux container, node v22.23.4, fast-anything 0.7.0 (`/root/.bun/bin/fast-anything` -> `@el4cteo/fast-anything-linux-x64`). Date: 2026-11-22.

| Check | Command | Exit |
| --- | --- | --- |
| Syntax | `node --check skills/reusable-data-search/bin/fast-anything.mjs` | 0 |
| Documented tests | `npm test` (`node --test "tests/**/*.test.mjs"`) | 0 (13/13 pass) |
| Focused tests | `npm run test:fast-anything` | 0 (8/8 pass) |
| Whitespace | `git diff --check` | 0 |
| Ignore rule | `git check-ignore -v .fast/state.json` | 0, `.gitignore:2:.fast/` |
| Real doctor | `node skills/reusable-data-search/bin/fast-anything.mjs doctor --dir /tmp/fa-probe` | 0, 16 lines, `truncated: false`, `exitCode: 0` |
| Help | `node skills/reusable-data-search/bin/fast-anything.mjs --help` | 0 (usage) |
| Denied command | `node skills/reusable-data-search/bin/fast-anything.mjs port` | 1, `not allowlisted: port` |
| Real scan | `node skills/reusable-data-search/bin/fast-anything.mjs scan --dir /tmp/fa-probe -- python3 app.py` | 0, `argv: ["scan","-C","/tmp/fa-probe","--","python3","app.py"]`, `shell: false` |
| Real candidates | `node skills/reusable-data-search/bin/fast-anything.mjs list-candidates --dir /tmp/fa-probe --max-results 5` | 0, `["app.py:slow_sum","app.py:add"]`, `total: 2`, `omitted: 0` |

Scan fixture (throwaway, not committed):

```python
def add(a, b):
    return a + b

def slow_sum(n):
    total = 0
    for i in range(n):
        total = add(total, i * i)
    return total

if __name__ == "__main__":
    print(slow_sum(200000))
```

### Not run

- `port`, `verify`, `enable`, `disable`, `bench`, `build`, `go`, `mcp`: deliberately refused by the allowlist and never executed.
- No network, provider, or credential call was made; `FAST_ANYTHING_BIN` was only overridden to a local fixture script in tests.
- Windows and macOS were not exercised; only Linux was verified.
- No commit, push, install, or other worktree was touched in this task.
