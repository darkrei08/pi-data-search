import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import {
  canonicalizeUrl,
  classifySource,
  freshness,
  deduplicate,
  boundContext,
  createAgentReachSession,
} from '../skills/reusable-data-search/bin/search.mjs';

const execFileAsync = promisify(execFile);
const cli = new URL('../skills/reusable-data-search/bin/search.mjs', import.meta.url);
const skillText = readFileSync(new URL('../skills/reusable-data-search/SKILL.md', import.meta.url), 'utf8');
const providerReferenceText = readFileSync(new URL('../skills/reusable-data-search/references/providers.md', import.meta.url), 'utf8');

function routeMatrix(markdown) {
  const start = markdown.indexOf('## Deterministic route matrix');
  const end = markdown.indexOf('\n## ', start + 1);
  return markdown.slice(start, end === -1 ? undefined : end).split('\n')
    .filter((line) => line.startsWith('| ') && !line.startsWith('| ---') && !line.startsWith('| Provider'))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
}

async function listen(handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test('provider matrix is complete and has no duplicate automatic attempts', () => {
  const rows = routeMatrix(providerReferenceText);
  const providers = ['HTTP', 'Firecrawl', 'Crawl4AI', 'Lightpanda', 'BrowserOS', 'Playwright', 'Scrapling', 'Scrape_01'];
  assert.deepEqual(rows.map((row) => row[0]), providers);
  assert.ok(rows.every((row) => row.length === 6 && row.slice(1).every(Boolean)));
  assert.deepEqual(
    rows.filter((row) => row[5].startsWith('automatic:')).map((row) => [row[0], row[5]]),
    [['HTTP', 'automatic: first'], ['Crawl4AI', 'automatic: second'], ['Playwright', 'automatic: final (opt-in)']],
  );
  assert.equal(new Set(rows.filter((row) => row[5].startsWith('automatic:')).map((row) => row[0])).size, 3);
  assert.deepEqual(rows.filter((row) => row[5] === 'explicit only').map((row) => row[0]), ['Firecrawl', 'Lightpanda', 'BrowserOS', 'Scrapling', 'Scrape_01']);
  assert.match(skillText, /The helper's only automatic fallback is `HTTP -> configured Crawl4AI -> opt-in Playwright`, once per provider and in that order\./);
  assert.match(providerReferenceText, /Route selection is need-based, not a provider fan-out\./);
});

test('canonicalizes sources and reports freshness without guessing publication dates', () => {
  assert.equal(canonicalizeUrl('https://github.com/acme/repo?utm_source=x&b=2&a=1#readme'), 'https://github.com/acme/repo?a=1&b=2');
  assert.equal(classifySource('https://github.com/acme/repo/blob/main/README.md'), 'github');
  assert.equal(classifySource('https://docs.example.test/api'), 'documentation');
  assert.deepEqual(freshness({ retrievedAt: '2026-10-27T00:00:00Z', now: '2026-10-27T01:00:00Z', maxAgeDays: 1 }), { status: 'fresh', ageDays: 0 });
  assert.deepEqual(freshness({ retrievedAt: null, now: '2026-10-27T01:00:00Z', maxAgeDays: 1 }), { status: 'unknown', ageDays: null });
});

test('deduplicates canonical URLs and repeated content, then bounds context', () => {
  const records = [
    { url: 'https://example.test/a?utm_campaign=x', title: 'A', text: 'same text', provider: 'http' },
    { url: 'https://example.test/a#fragment', title: 'A copy', text: 'same text', provider: 'crawl4ai' },
    { url: 'https://example.test/b', title: 'B', text: 'different text', provider: 'http' },
  ];
  const unique = deduplicate(records);
  assert.equal(unique.length, 2);
  assert.deepEqual(unique[0].providers, ['http', 'crawl4ai']);
  const bounded = boundContext(unique, { maxResults: 1, maxChars: 8 });
  assert.equal(bounded.records.length, 1);
  assert.equal(bounded.records[0].text, 'same te…');
  assert.equal(bounded.truncated, true);
});

test('CLI returns citations and freshness for a successful HTTP fetch', async () => {
  const fixture = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Fixture docs</title></head><body><h1>Official answer</h1><p>Use the documented API.</p></body></html>');
  });
  try {
    const { stdout } = await execFileAsync(process.execPath, [cli.pathname, '--url', `${fixture.url}/docs`, '--json'], { env: { ...process.env, CRAWL4AI_URL: '' } });
    const result = JSON.parse(stdout);
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].provider, 'http');
    assert.equal(result.records[0].citation.url, `${fixture.url}/docs`);
    assert.equal(result.records[0].freshness.status, 'fresh');
    assert.match(result.records[0].text, /Official answer/);
  } finally {
    await close(fixture.server);
  }
});

test('CLI falls back to the configured Crawl4AI route after HTTP failure', async () => {
  const target = await listen((req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('unavailable');
  });
  const crawl = await listen(async (req, res) => {
    assert.equal(req.url, '/crawl');
    assert.equal(req.headers.authorization, 'Bearer test-token');
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.deepEqual(JSON.parse(body).urls, [`${target.url}/page`]);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ results: [{ url: `${target.url}/page`, markdown: '# Crawled answer' }] }));
  });
  try {
    const { stdout } = await execFileAsync(process.execPath, [cli.pathname, '--url', `${target.url}/page`, '--json'], {
      env: { ...process.env, CRAWL4AI_URL: `${crawl.url}/crawl`, CRAWL4AI_API_TOKEN: 'test-token' },
    });
    const result = JSON.parse(stdout);
    assert.equal(result.records[0].provider, 'crawl4ai');
    assert.match(result.records[0].text, /Crawled answer/);
    assert.doesNotMatch(stdout, /test-token/);
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('CLI reports provider exhaustion without leaking credentials', async () => {
  const target = await listen((req, res) => {
    res.writeHead(503);
    res.end('no');
  });
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [cli.pathname, '--url', `${target.url}/page`, '--json'], {
        env: { ...process.env, CRAWL4AI_URL: `${target.url}/crawl`, CRAWL4AI_API_TOKEN: 'secret-token', RESEARCH_ENABLE_PLAYWRIGHT: '0' },
      }),
      (error) => {
        assert.equal(error.code, 1);
        assert.doesNotMatch(error.stdout + error.stderr, /secret-token/);
        assert.match(error.stdout + error.stderr, /provider_unavailable/);
        return true;
      },
    );
  } finally {
    await close(target.server);
  }
});

test('agent-reach requires explicit authorization and a dedicated browser profile', () => {
  const base = {
    authorization: { granted: true, authorizedAt: '2026-11-19T09:00:00Z' },
    profile: { id: 'agent-reach-research', dedicated: true },
    session: 'session-2026-11-19-01',
  };
  assert.throws(() => createAgentReachSession({ ...base, authorization: undefined }), { code: 'AGENT_REACH_AUTHORIZATION_REQUIRED' });
  assert.throws(() => createAgentReachSession({ ...base, authorization: { granted: false, authorizedAt: '2026-11-19T09:00:00Z' } }), { code: 'AGENT_REACH_AUTHORIZATION_REQUIRED' });
  assert.throws(() => createAgentReachSession({ ...base, authorization: { granted: true } }), { code: 'AGENT_REACH_AUTHORIZATION_REQUIRED' });
  assert.throws(() => createAgentReachSession({ ...base, profile: { id: 'agent-reach-research' } }), { code: 'AGENT_REACH_PROFILE_REQUIRED' });
  assert.throws(() => createAgentReachSession({ ...base, profile: { id: 'default', dedicated: true } }), { code: 'AGENT_REACH_PROFILE_REQUIRED' });
  assert.throws(() => createAgentReachSession({ ...base, session: undefined }), { code: 'AGENT_REACH_SESSION_REQUIRED' });
  assert.throws(() => createAgentReachSession({ ...base, session: 'cookie=abc; Path=/' }), { code: 'AGENT_REACH_SESSION_REQUIRED' });
  assert.throws(() => createAgentReachSession({ ...base, session: 'eyJhbGciOiJIUzI1NiJ9.payload.signature' }), { code: 'AGENT_REACH_SESSION_REQUIRED' });
  assert.equal(createAgentReachSession(base).route, 'browseros');
});

test('agent-reach session references omit secret material and redact URLs', () => {
  const marker = 'DO-NOT-PERSIST-7f3a';
  const reference = createAgentReachSession({
    authorization: { granted: true, authorizedAt: '2026-11-19T09:00:00Z', cookie: marker },
    profile: { id: 'agent-reach-research', dedicated: true, cookies: marker },
    session: 'session-2026-11-19-01',
    cookies: marker,
    localStorage: marker,
    credentials: { refreshToken: marker },
    now: '2026-11-20T00:00:00Z',
    sources: [{
      url: `https://user:pass@social.example/posts/1?access_token=${marker}&id=42#frag`,
      title: `Public post token=${marker}`,
      provider: 'browseros',
      retrievedAt: '2026-11-19T00:00:00Z',
      text: marker,
      raw: marker,
      cookie: marker,
    }],
  });
  const serialized = JSON.stringify(reference);
  assert.equal(reference.sources[0].citation.url, 'https://social.example/posts/1?id=42');
  assert.equal(reference.sources[0].provider, 'browseros');
  assert.equal(reference.sources[0].sourceType, 'web');
  assert.doesNotMatch(serialized, new RegExp(marker));
  assert.doesNotMatch(serialized, /cookies|localStorage|refreshToken|access_token/);
});

test('agent-reach references deduplicate and bound resumable citations', () => {
  const reference = createAgentReachSession({
    authorization: { granted: true, authorizedAt: '2026-11-19T09:00:00Z' },
    profile: { id: 'agent-reach-research', dedicated: true },
    session: 'session-2026-11-19-01',
    now: '2026-11-20T00:00:00Z',
    maxSources: 2,
    sources: [
      { url: 'https://social.example/posts/1?utm_source=x', title: 'One', provider: 'browseros', retrievedAt: '2026-11-19T00:00:00Z' },
      { url: 'https://social.example/posts/1', title: 'One copy', provider: 'firecrawl', retrievedAt: '2026-11-19T00:00:00Z' },
      { url: 'https://official.example/report', title: 'R'.repeat(500), provider: 'http', retrievedAt: '2026-11-19T00:00:00Z' },
      { url: 'https://social.example/posts/2', title: 'Two', provider: 'browseros', retrievedAt: '2026-11-19T00:00:00Z' },
    ],
  });
  assert.equal(reference.sources.length, 2);
  assert.equal(reference.sources[0].url, 'https://social.example/posts/1');
  assert.deepEqual(reference.sources[0].providers, ['browseros', 'firecrawl']);
  assert.equal(reference.sources[1].title.length, 200);
  assert.equal(reference.sources[0].freshness.status, 'fresh');
  assert.equal(reference.truncated, true);
  assert.equal(reference.omitted, 1);
});

test('agent-reach documentation states the authorization and non-persistence contract', () => {
  const agentReachText = readFileSync(new URL('../skills/reusable-data-search/references/agent-reach.md', import.meta.url), 'utf8');
  assert.match(skillText, /Agent Reach/);
  assert.match(agentReachText, /explicit human authorization/);
  assert.match(agentReachText, /dedicated profile/);
  assert.match(agentReachText, /never[^\n]*(cookies|localStorage|refresh tokens)/i);
  assert.match(agentReachText, /createAgentReachSession/);
  assert.match(agentReachText, /no installed skill named `agent-reach`/);
});
