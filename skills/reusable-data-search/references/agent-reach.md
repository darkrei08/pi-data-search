# Agent Reach research capability

Agent Reach extends Data Search to social platforms and other public sources that the normal route matrix cannot read, while authenticated sources continue to use BrowserOS. It is a capability layered on the existing routes, not a replacement provider and not a new automatic fallback.

## Registry and dependency check

Verified 2026-11-19: there is no installed skill named `agent-reach`. The optional Agent Reach CLI is a third-party tool owned and adapted by [`data-research-stack`](https://github.com/darkrei08/data-research-stack), which pins `Panniantong/Agent-Reach` `v1.6.1` and installs it from the GitHub release with `uv tool install`, never from PyPI. This repository does not vendor, install, or require Agent Reach. If it is absent, report the blocked optional route instead of inventing an endpoint or dependency.

## Route decision

| Need | Route | Rule |
| --- | --- | --- |
| Public social post, video, or thread with no login | Existing HTTP, Firecrawl, or Crawl4AI first; optional Agent Reach public-read fallback | Use Agent Reach only when it is explicitly enabled and the selected primary route reports an unsupported platform or missing body/subtitles. Do not run both routes for the same need. |
| Official documentation, release, issue, or public report | HTTP, Firecrawl, Crawl4AI, or Context7 | Keep the existing route matrix and canonical citation rules. Agent Reach is not needed. |
| Authenticated or stateful social session | BrowserOS | Requires explicit human authorization and a dedicated profile. Never silently switch profiles or reuse another person's session. |
| Resilient public extraction against anti-bot protection | Scrapling | Use its configured direct MCP/UI surface; Agent Reach is not a second attempt. |
| Durable multi-page dataset | Scrape_01 | Keep checkpoints and dataset ownership there, not in a session reference. |

The deterministic helper still attempts only `HTTP -> configured Crawl4AI -> opt-in Playwright`. Firecrawl, Lightpanda, BrowserOS, Scrapling, Scrape_01, and Agent Reach stay explicit.

## Operator authorization

Before any authenticated BrowserOS collection, the operator must confirm all of the following in the current task:

- the target source and the research purpose;
- permission to use the named account or session for read-only collection;
- one dedicated BrowserOS profile, never the shared or default profile;
- the scope of the collection and the time it is authorized for.

Record the authorization time in the research notes. If authorization is missing, expired, or ambiguous, stop at that boundary and report the blocked source. Do not probe another profile, port, or account.

## Session lifecycle

1. **Authorize**: the operator grants the scoped read-only use above.
2. **Attach**: open the dedicated BrowserOS profile and perform the required interactive login yourself. The helper never handles credentials.
3. **Collect**: read only the pages needed for the task through the authorized BrowserOS surface. Keep extraction bounded and cite the canonical URL.
4. **Record a safe reference**: persist only non-secret handles and bounded citations with `createAgentReachSession`.
5. **Release**: close the session when the authorization window ends. Do not copy browser state or extend a session by exporting cookies.

A session reference may contain only:

- the dedicated profile handle and opaque session handle;
- authorization granted flag and authorization time;
- canonical URLs, titles, provider/source type, retrieval time, and freshness;
- bounded citation metadata and truncation/omission counts.

Never extract, print, copy, persist, transmit, or commit cookies, localStorage, refresh tokens, account credentials, raw authenticated page content, or any other secret material. URLs are stripped of userinfo and sensitive query parameters (`token`, `access_token`, `session`, `signature`, and similar keys). Unknown source fields and extra input fields are ignored rather than serialized.

## Resumable searches

Use [`createAgentReachSession`](../bin/search.mjs) to produce the only resumable record. The helper accepts authorization, a dedicated profile, a session handle, and citation sources, then returns bounded citations without page bodies or secrets.

```js
import { createAgentReachSession } from './skills/reusable-data-search/bin/search.mjs';

const reference = createAgentReachSession({
  authorization: { granted: true, authorizedAt: '2026-11-19T09:00:00Z' },
  profile: { id: 'agent-reach-research', dedicated: true },
  session: 'session-2026-11-19-01',
  sources: [{
    url: 'https://social.example/posts/1',
    title: 'Public post',
    provider: 'browseros',
    retrievedAt: '2026-11-19T09:05:00Z',
  }],
});
```

To resume later, load the saved reference, ask the operator to reauthorize the same dedicated profile, and attach a fresh session handle. Compare canonical URLs, retrieval times, and freshness before adding new evidence. The old reference is a citation index, not a credential: it cannot restore login state or bypass the authorization boundary.

## Optional public-read Agent Reach adapter

When the stack adapter is installed and explicitly enabled, Pi may select it for an unsupported public social platform after the primary route fails. The stack owns these settings; this repository only consumes their documented behavior:

```bash
AGENT_REACH_ENABLED=1
AGENT_REACH_BIN=/absolute/path/to/agent-reach
AGENT_REACH_PROFILE=public-read
AGENT_REACH_TIMEOUT_MS=30000
```

Only the `public-read` profile is allowed. Its result contains normalized `title`, `url`, `author`, `published_at`, and `text`; upstream raw data is not forwarded. `NEED_LOGIN`, `RATE_LIMITED`, `PLATFORM_BLOCKED`, timeout, and malformed JSON remain explicit failures. Login and channel setup are user-owned actions, so a login-required result is a boundary, not permission to switch to BrowserOS automatically.

## Failure handling

Preserve the selected route's error and the next human or configuration action. Do not fan out, retry a different owner, or convert an unauthenticated public failure into an authenticated BrowserOS attempt. Report unavailable providers honestly and never fabricate evidence.
