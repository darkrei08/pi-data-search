# Agent Reach social and official-source research
ODD specification for integrating an Agent Reach capability into the reusable Data Search skill.
Source of truth for the scoped contract, tests, verification, and delivery.

## Specs

1. **S1**: "Research can analyze social networks and official information sources through the existing reusable-data-search route matrix, including explicitly authorized authenticated BrowserOS sessions when needed."
2. **S2**: "The installed skill registry is verified rather than assumed: no exact `agent-reach` skill is invented or installed as a dependency. The optional Agent Reach CLI remains owned by `data-research-stack` and is used only as an explicit public-read fallback when a primary route reports an unsupported platform or missing body/subtitles."
3. **S3**: "Public HTTP, Firecrawl, and Crawl4AI behavior is unchanged. Authenticated or stateful sources use BrowserOS only after an explicit human authorization boundary and a dedicated profile; there is no silent profile switch."
4. **S4**: "Never extract, print, copy, persist, transmit, or commit cookies, localStorage, refresh tokens, account credentials, or raw authenticated page content beyond bounded redacted evidence. Session references persist only non-secret profile/session handles, canonical URLs, retrieval time, source identity, freshness, and bounded citations."
5. **S5**: "Focused tests cover authorization gating, dedicated-profile/session-handle requirements, secret redaction and non-persistence, bounded output, deduplication, and unchanged public-route behavior."
6. **S6**: "English documentation and examples cover the route decision, operator authorization, session lifecycle, and resuming future searches without touching cookie material."
7. **S7**: "Do not add dependencies or services, vendor Agent Reach, or copy browser profiles or credentials."
8. **S8**: "Run focused tests, the full documented check, a security/audit review, commit the work, push `feat/agent-reach-social-research`, and perform only an unambiguous repository PR step."

## Tasks

- T1 (S1-S4): Add the Agent Reach route decision, authorization/session-reference contract, and safe helper implementation. Route: `skills/reusable-data-search/**.`
- T2 (S5): Add focused tests before implementation and confirm red then green. Route: `tests/**.`
- T3 (S6): Document route selection, operator authorization, session lifecycle, resumption, and secret prohibitions. Route: `README.md`, `docs/**.`
- T4 (S7-S8): Run checks, security review, inspect the diff, commit, push, and open the repository PR if the target is unambiguous. Route: repository delivery.

## Log

L1: Work only in `/root/git/personale/pi.dev/pi-data-search/.worktrees/agent-reach-social-research` on branch `feat/agent-reach-social-research`. Read repository instructions, the reusable-data-search skill, helper, tests, provider matrix, docs, and issue/ODD state before editing. Inspected the related `data-research-stack` Agent Reach adapter as optional source evidence only; it was not edited, copied, or added as a dependency.

L2: Registry check found no installed skill named `agent-reach`. The related stack adapter (`data-research-stack-agent-reach@e8f2c82`) documents optional `Panniantong/Agent-Reach` `v1.6.1` public-read behavior, but this repository does not vendor it or require it.

L3: Scope is the existing route matrix plus a safe session-reference helper. Public HTTP/Firecrawl/Crawl4AI routes stay unchanged; authenticated/stateful work remains BrowserOS with explicit authorization and a dedicated profile.

L4: Added focused tests first and observed red (`createAgentReachSession` export missing, then missing reference documentation), then implemented `createAgentReachSession` with authorization gating, dedicated-profile/default-profile rejection, opaque-handle validation, URL and title redaction, provider allowlisting, URL deduplication, and bounded citations. Public HTTP/Crawl4AI/Playwright paths were not changed.

L5: Documentation added in `skills/reusable-data-search/references/agent-reach.md`, `SKILL.md`, `providers.md`, `README.md`, and `docs/reusable-data-search.md`. The route decision keeps HTTP/Firecrawl/Crawl4AI first, uses optional Agent Reach `public-read` only as an explicit fallback, and keeps authenticated BrowserOS work behind explicit authorization plus a dedicated profile.

L6: Verified checks: `node --check skills/reusable-data-search/bin/search.mjs` PASS; `node --test tests/reusable-data-search.test.mjs` PASS (10/10); `npm test` PASS (10/10); public `example.com` HTTP JSON fetch PASS; `git diff --check` PASS; `npm pack --dry-run` PASS (9 intended files). Focused security review PASS with residual pattern-based title-redaction risk and no live BrowserOS/Agent Reach session exercised. `npm audit --audit-level=low` is NOT APPLICABLE because the package has no runtime dependencies or lockfile (`ENOLOCK`).

L7: Delivery: conventional commit for this work unit, push branch `feat/agent-reach-social-research`, and PR only if the repository target and policy are unambiguous. Existing issue #1 is closed and belongs to the earlier standalone publication; no new issue was invented.
