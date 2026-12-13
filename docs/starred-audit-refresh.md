# Starred repository audit refresh (PDS-13, #23)

Date: 2026-12-13. Method: paginated `gh api user/starred`, candidate state via
`gh api repos/<owner>/<repo>` (archived/pushed_at/stars/description).
No unstars performed. Baseline: 2026-12-07 inventory (565 starred, per #23).
Current: 626 starred (+61 net).

## Candidate verdicts

| Candidate | Repo | State (2026-12-13) | Verdict | Evidence / rationale |
|---|---|---|---|---|
| DonSeTch | `dondai44423/donsetch` | active, pushed 2026-12-13, 1301★ | ADOPT | Already integrated as discovery provider (PDS-05, `bin/discovery.mjs`); upstream still shipping. Keep. |
| MinerU | `opendatalab/MinerU` | active, pushed 2026-12-13, 85155★ | REFERENCE | Document route candidate; verdict pending PDS-10 benchmark (#21) vs AnyDoc. No adoption before measured comparison. |
| AnyDoc | `firecrawl/anydoc` | active, last push 2026-11-18, 23967★ | REFERENCE | Document route candidate (#21); 25 days without push at audit date — watch velocity during benchmark. |
| Agent-Reach | `Panniantong/Agent-Reach` | active, pushed 2026-12-12, 120036★ | DEFER | Social-platform reading (Twitter/Reddit/…) overlaps the explicit BrowserOS route; contract v1 keeps authenticated/social routes explicit, never helper fallbacks. Revisit only with a measured gap. |
| pi-autoresearch | `davebcn87/pi-autoresearch` | active, last push 2026-12-04, 8557★ | REFERENCE | Autonomous experiment loop for Pi; adjacent (research automation) but outside the data-search engine contract. No integration candidate. |
| Last30Days | `mvanhorn/last30days-skill` | active, pushed 2026-12-13, 84071★ | DEFER | Agentic social search skill; overlaps discovery surface. No measured need while DonSeTch discovery serves query→candidates. |
| API-Anything | `goodnight000/api-anything` | active, pushed 2026-12-13, 4445★ | REFERENCE | Website→API learning; plausible future explicit route. Unevaluated; REFERENCE until a route-gap ticket measures it. |
| Obscura | `h4ckf0r0day/obscura` | active, pushed 2026-12-13, 41054★ | REFERENCE | Headless browser for agents; incumbent compat route is Playwright (deprecated in contract v1). Unevaluated replacement candidate. |

## Diff vs 2026-12-07 baseline

- Starred count: 565 → 626 (+61 net; additions/deletions per-repo not separable
  from the saved baseline, which was count-only in #23).
- All eight named candidates remain starred and unarchived.
- No verdict changes vs prior decisions recorded in map tickets: DonSeTch ADOPT
  stands (implemented); MinerU/AnyDoc remain benchmark-gated (#21);
  no new ADOPT from this refresh.

## Acceptance check (#23)

- Inventory refreshed via paginated gh API: YES (626).
- Diffed vs saved snapshot: count-level (565 baseline from #23; per-repo snapshot not retained).
- Prior decisions checked: YES (PDS-05 DonSeTch adoption; #21 gating).
- Each verdict cites source evidence: YES (table above).
- No unstars: YES.
