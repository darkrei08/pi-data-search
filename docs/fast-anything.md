# fast-anything bridge

`skills/reusable-data-search/bin/fast-anything.mjs` is a read-only bridge to the locally installed `fast-anything` CLI (v0.7.0 at time of writing). It exists to use the profiler surface from a Pi workflow without exposing anything that rewrites an application.

## Allowlist

Only three subcommands are accepted. Anything else (`port`, `verify`, `enable`, `disable`, `bench`, `go`, `build`, `mcp`) is rejected before a process is spawned.

| Wrapper subcommand | Delegates to | Reads/writes |
| --- | --- | --- |
| `doctor` | `fast-anything doctor -C <dir>` | local toolchain and agent versions only |
| `scan` | `fast-anything scan -C <dir> -- <command...>` | runs the given app under its profiler; writes only `.fast/` |
| `list-candidates` | reads `<dir>/.fast/state.json` | no process, no writes |

Every delegation uses `spawn(bin, argv, { shell: false })` with an argv array, so spaced paths stay single arguments and no shell metacharacter is interpreted. `bin` is `$FAST_ANYTHING_BIN` or `fast-anything` from `PATH`. Each run has a timeout (`--timeout-ms`, default `120000`) and bounded output (`--max-chars`, default `12000`).

## Usage

```bash
node skills/reusable-data-search/bin/fast-anything.mjs doctor --dir . | jq .
node skills/reusable-data-search/bin/fast-anything.mjs scan --dir . -- python3 app.py | jq .
node skills/reusable-data-search/bin/fast-anything.mjs list-candidates --dir . --max-results 5 --max-chars 4000 | jq .
```

The CLI always prints one JSON report: `command`, `argv`, `shell`, `exitCode`, `signal`, `timedOut`, `truncated`, `omitted`, `output` (or `candidates`, `scanCommand`, `total` for `list-candidates`). Child exit codes are propagated; `1` marks a usage error, a missing `.fast/state.json`, or an unavailable binary.

## Limits

- `scan` profile artifact names, `.fast/` layout, and state schema belong to fast-anything 0.7.0; `.gitignore` excludes `.fast/`, and `list-candidates` reports `scan_state_invalid` instead of guessing when the schema changes.
- `scan` is the only subcommand that mutates anything (inside `.fast/`), because profiling requires running the app. It is not a sandbox: pass the app command you intend to run.
- No benchmark, port, verification, enablement, or provider call is performed by this wrapper; those remain explicit human steps.
- Verified locally on Linux only (`doctor` passes on cargo/python/node/go/php/clang/bun, `java` is too old, `dotnet`/`ruby`/`deno` are absent). Windows and macOS were not exercised.
