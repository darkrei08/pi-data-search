import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAllowHostedKeyless } from '../skills/pi-data-search/bin/budget.mjs';
import { fileURLToPath } from 'node:url';
import {
  canonicalizeUrl,
  classifySource,
  freshness,
  deduplicate,
  boundContext,
  rankRecords,
  assertPublicDestination,
  collect,
  fetchResearch,
} from '../skills/pi-data-search/bin/search.mjs';

// Isolate operator policy: point the agent dir at an empty temp dir so the
// developer's real settings.json (which may opt in to hosted keyless) never
// leaks into policy assertions. Tests that exercise the settings channel
// override PI_CODING_AGENT_DIR themselves.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), 'pds-test-agentdir-'));
delete process.env.RESEARCH_ALLOW_HOSTED_KEYLESS;

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL('../skills/pi-data-search/bin/search.mjs', import.meta.url));
const skillText = readFileSync(new URL('../skills/pi-data-search/SKILL.md', import.meta.url), 'utf8');
const providerReferenceText = readFileSync(new URL('../skills/pi-data-search/references/providers.md', import.meta.url), 'utf8');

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

const lookupReturning = (entries) => async () => entries;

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
  assert.deepEqual(rows.filter((row) => row[5] === 'explicit only').map((row) => row[0]), ['Firecrawl', 'BrowserOS', 'Scrapling', 'Scrape_01']);
  assert.equal(rows.find((row) => row[0] === 'Lightpanda')[5], 'reference only — never select');
  assert.match(skillText, /The helper's only automatic fallback is `HTTP -> configured Crawl4AI -> opt-in Playwright`, once per provider and in that order\./);
  assert.match(providerReferenceText, /Route selection is need-based, not a provider fan-out\./);
});

test('canonicalizes sources and reports freshness without guessing publication dates', () => {
  assert.equal(canonicalizeUrl('https://github.com/acme/repo?utm_source=x&b=2&a=1#readme'), 'https://github.com/acme/repo?a=1&b=2');
  assert.equal(classifySource('https://github.com/acme/repo/blob/main/README.md'), 'github');
  assert.equal(classifySource('https://docs.example.test/api'), 'documentation');
  assert.deepEqual(freshness({ retrievedAt: '2026-10-27T00:00:00Z', now: '2026-10-27T01:00:00Z', maxAgeDays: 1 }), { status: 'unknown', ageDays: null });
  assert.deepEqual(freshness({ publishedAt: '2026-10-27T00:00:00Z', now: '2026-10-27T01:00:00Z', maxAgeDays: 1 }), { status: 'fresh', ageDays: 0 });
  assert.deepEqual(freshness({ publishedAt: '2026-09-01T00:00:00Z', now: '2026-10-27T01:00:00Z', maxAgeDays: 30 }), { status: 'stale', ageDays: 56 });
  assert.deepEqual(freshness({ retrievedAt: null, now: '2026-10-27T01:00:00Z', maxAgeDays: 1 }), { status: 'unknown', ageDays: null });
});

test('operator policy resolver is deny-wins across env and settings file', () => {
  const previousEnv = process.env.RESEARCH_ALLOW_HOSTED_KEYLESS;
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'pds-policy-'));
  const setSettings = (value) => writeFileSync(join(dir, 'settings.json'), JSON.stringify({ extensionSettings: { 'pi-data-search': { allowHostedKeyless: value } } }));
  try {
    process.env.PI_CODING_AGENT_DIR = dir;
    const cases = [
      // [env, settings, expected]
      [undefined, undefined, false],
      ['1', undefined, true],
      [undefined, true, true],
      ['1', true, true],
      ['1', false, false],
      ['0', true, false],
      ['false', true, false],
      [undefined, false, false],
      ['yes', undefined, false],
      [undefined, 'true', false],
    ];
    for (const [env, settings, expected] of cases) {
      if (env === undefined) delete process.env.RESEARCH_ALLOW_HOSTED_KEYLESS;
      else process.env.RESEARCH_ALLOW_HOSTED_KEYLESS = env;
      if (settings === undefined) writeFileSync(join(dir, 'settings.json'), '{}');
      else setSettings(settings);
      assert.equal(resolveAllowHostedKeyless(), expected, `env=${env} settings=${settings}`);
    }
    // Explicit CLI enable cannot override an explicit denial either.
    process.env.RESEARCH_ALLOW_HOSTED_KEYLESS = '0';
    setSettings(true);
    assert.equal(resolveAllowHostedKeyless(true), false);
  } finally {
    if (previousEnv === undefined) delete process.env.RESEARCH_ALLOW_HOSTED_KEYLESS;
    else process.env.RESEARCH_ALLOW_HOSTED_KEYLESS = previousEnv;
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
  }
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
  const bounded = boundContext(unique, { maxResults: 1, maxChars: 111 });
  assert.equal(bounded.records.length, 1);
  assert.equal(bounded.records[0].text, 'same t…');
  assert.equal(bounded.truncated, true);
  const colliding = deduplicate([
    { url: 'https://example.test/p?token=redacted', title: 'P', text: 'first', provider: 'http' },
    { url: 'https://example.test/p?token=redacted', title: 'P', text: 'second', provider: 'crawl4ai' },
  ]);
  assert.deepEqual(colliding.map((record) => record.text).sort(), ['first', 'second']);
});

test('boundContext shares budget fairly instead of starving later records', () => {
  const records = [0, 1, 2].map((i) => ({
    url: `https://example.test/r${i}`, title: `R${i}`, text: 'x'.repeat(5000), provider: 'http',
    citation: { url: `https://example.test/r${i}`, title: `R${i}`, retrievedAt: '2026-12-13T00:00:00Z' },
  }));
  const bounded = boundContext(records, { maxResults: 3, maxChars: 3000 });
  assert.equal(bounded.records.length, 3);
  for (const record of bounded.records) assert.equal(record.text.length < 5000, true);
});

test('collect returns citations and freshness for a successful HTTP fetch', async () => {
  const fixture = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Fixture docs</title></head><body><h1>Official answer</h1><p>Use the documented API.</p></body></html>');
  });
  try {
    const result = await collect([`${fixture.url}/docs`], { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].provider, 'http');
    assert.equal(result.records[0].citation.url, `${fixture.url}/docs`);
    assert.equal(result.records[0].freshness.status, 'unknown');
    assert.equal(result.records[0].retrieval.ageDays, 0);
    assert.deepEqual(result.records[0].duplicateUrls, []);
    assert.match(result.records[0].text, /Official answer/);
  } finally {
    await close(fixture.server);
  }
});

test('falls back to the configured Crawl4AI route after HTTP failure', async () => {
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
    const { record } = await fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.equal(record.provider, 'crawl4ai');
    assert.match(record.text, /Crawled answer/);
    assert.doesNotMatch(JSON.stringify(record), /test-token/);
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('rejects credentialed and private destinations unless explicitly allowed', async () => {
  for (const url of ['file:///etc/passwd', 'http://user:pass@example.com/', 'http://localhost:8080/', 'http://127.0.0.1:8080/', 'http://10.1.2.3/', 'http://192.0.0.1/', 'http://192.0.0.170/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/', 'http://[fe80::1]/', 'http://[ff02::1]/', 'http://[fc00::1]/', 'http://[fd12:3456:789a::1]/', 'http://[fec0::1]/', 'http://[64:ff9b::7f00:1]/', 'http://[2002:7f00:1::]/', 'http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/', 'http://[2001:2::1]/', 'http://[2001:10::1]/', 'http://[2001:20::1]/', 'http://[2001:1f:ffff::1]/', 'http://[2001:20:1000::1]/', 'http://[0:1::1]/', 'http://[4000::1]/', 'http://[::8.8.8.8]/']) {
    await assert.rejects(assertPublicDestination(url), (error) => ['UNSAFE_DESTINATION', 'INVALID_DESTINATION'].includes(error.code), url);
  }
  assert.equal(String(await assertPublicDestination('http://127.0.0.1:8080/x', { allowPrivateNetwork: true })), 'http://127.0.0.1:8080/x');
  assert.equal(String(await assertPublicDestination('http://192.0.1.1/')), 'http://192.0.1.1/');
  assert.equal(String(await assertPublicDestination('http://192.0.0.9/')), 'http://192.0.0.9/');
  assert.equal(String(await assertPublicDestination('http://[2001:4860:4860::8888]/')), 'http://[2001:4860:4860::8888]/');
  assert.equal(String(await assertPublicDestination('http://[2606:4700:4700::1111]/')), 'http://[2606:4700:4700::1111]/');
  assert.equal(String(await assertPublicDestination('http://example.test/', { lookupImpl: lookupReturning([{ address: '93.184.216.34', family: 4 }]) })), 'http://example.test/');
});

test('validated addresses are pinned across the http request and same-origin redirects', async () => {
  const target = await listen((req, res) => {
    if (req.url === '/redir') { res.writeHead(302, { location: '/page' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body><p>pinned prose</p></body></html>');
  });
  try {
    let lookups = 0;
    const countingLookup = async () => { lookups += 1; return [{ address: '127.0.0.1', family: 4 }]; };
    const port = new URL(target.url).port;
    await fetchResearch(`http://pinned.invalid:${port}/page`, { allowPrivateNetwork: true, lookupImpl: countingLookup, crawl4aiUrl: '' });
    assert.equal(lookups, 1);
    lookups = 0;
    await fetchResearch(`http://pinned.invalid:${port}/redir`, { allowPrivateNetwork: true, lookupImpl: countingLookup, crawl4aiUrl: '' });
    assert.equal(lookups, 1);
    lookups = 0;
    const batch = await collect([`http://pinned.invalid:${port}/page`, `http://pinned.invalid:${port}/page`, `http://pinned.invalid:${port}/redir`], { allowPrivateNetwork: true, lookupImpl: countingLookup, crawl4aiUrl: '' });
    assert.equal(batch.records.length, 1);
    assert.equal(lookups, 1);
  } finally {
    await close(target.server);
  }
});

test('fails closed on mixed, empty, malformed or failed DNS answers', async () => {
  await assert.rejects(assertPublicDestination('http://mixed.test/', { lookupImpl: lookupReturning([{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]) }), (error) => error.code === 'UNSAFE_DESTINATION');
  await assert.rejects(assertPublicDestination('http://v6-mixed.test/', { lookupImpl: lookupReturning([{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }, { address: '::ffff:127.0.0.1', family: 6 }]) }), (error) => error.code === 'UNSAFE_DESTINATION');
  await assert.rejects(assertPublicDestination('http://empty.test/', { lookupImpl: lookupReturning([]) }), (error) => error.code === 'UNSAFE_DESTINATION');
  await assert.rejects(assertPublicDestination('http://malformed.test/', { lookupImpl: lookupReturning([{ address: 'not-an-ip', family: 4 }]) }), (error) => error.code === 'UNSAFE_DESTINATION');
  await assert.rejects(assertPublicDestination('http://broken.test/', { lookupImpl: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); } }), (error) => error.code === 'DNS_FAILED');
  await assert.rejects(assertPublicDestination('http://slow.test/', { lookupImpl: () => new Promise(() => {}), timeoutMs: 30 }), (error) => error.code === 'TIMEOUT');
  await assert.rejects(assertPublicDestination('http://example.test/', { lookupImpl: lookupReturning([{ address: '93.184.216.34', family: 4 }]), timeoutMs: 0 }), (error) => error.code === 'TIMEOUT');
  await assert.rejects(fetchResearch('http://127.0.0.1:9/x'), (error) => {
    assert.equal(error.code, 'UNSAFE_DESTINATION');
    assert.equal(error.attempts[0].provider, 'http');
    assert.equal(error.attempts[0].code, 'UNSAFE_DESTINATION');
    return true;
  });
});

test('CLI refuses a private destination before contacting it', async () => {
  let requests = 0;
  const fixture = await listen((req, res) => { requests += 1; res.writeHead(200); res.end('should not be reached'); });
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [cli, '--url', `${fixture.url}/page`, '--json']),
      (error) => {
        assert.equal(error.code, 1);
        assert.match(error.stderr, /unsafe_destination/);
        return true;
      },
    );
    assert.equal(requests, 0);
  } finally {
    await close(fixture.server);
  }
});

test('every gated status stops escalation with zero further provider calls', async () => {
  let crawlRequests = 0;
  const crawl = await listen((req, res) => { crawlRequests += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  try {
    for (const status of [401, 403, 407, 429]) {
      const target = await listen((req, res) => { res.writeHead(status); res.end('gated'); });
      try {
        await assert.rejects(fetchResearch(`${target.url}/private`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
          assert.equal(error.code, 'GATED_DESTINATION', String(status));
          assert.doesNotMatch(JSON.stringify(error.attempts), /test-token/);
          return true;
        });
      } finally {
        await close(target.server);
      }
    }
    assert.equal(crawlRequests, 0);
  } finally {
    await close(crawl.server);
  }
});

test('does not follow a redirect to a credentialed URL or leak the credential', async () => {
  const fixture = await listen((req, res) => {
    res.writeHead(302, { location: 'http://user:sup3rsecret@127.0.0.1:1/next' });
    res.end();
  });
  try {
    await assert.rejects(fetchResearch(`${fixture.url}/start`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.doesNotMatch(error.message + JSON.stringify(error.attempts), /sup3rsecret/);
      return true;
    });
  } finally {
    await close(fixture.server);
  }
});

test('CLI rejects a non-numeric bound instead of silently returning nothing', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cli, '--url', 'http://127.0.0.1:1/x', '--max-results', 'abc']),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /invalid_request/);
      return true;
    },
  );
});

test('CLI redacts credentials from reported failures', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cli, '--url', 'http://alice:sup3rsecret@127.0.0.1:1/x?token=abc', '--json']),
    (error) => {
      assert.equal(error.code, 1);
      assert.doesNotMatch(error.stdout + error.stderr, /sup3rsecret|token=abc|alice/);
      assert.match(error.stderr, /unsafe_destination/);
      return true;
    },
  );
});

test('connects only to the address the DNS validation approved', async () => {
  let requests = 0;
  const fixture = await listen((req, res) => { requests += 1; res.writeHead(200); res.end('must not be reached'); });
  const port = new URL(fixture.url).port;
  try {
    await assert.rejects(
      fetchResearch(`http://pinned.invalid:${port}/page`, { allowPrivateNetwork: true, crawl4aiUrl: '', lookupImpl: lookupReturning([{ address: '127.0.0.2', family: 4 }]) }),
      (error) => {
        assert.equal(error.code, 'PROVIDER_UNAVAILABLE');
        // Linux loopback refuses 127.0.0.2 fast; macOS runners filter/drop the
        // SYN so the pinned attempt times out. Either proves the client tried
        // only the validated address; requests===0 below is the security assert.
        assert.ok(['ECONNREFUSED', 'TIMEOUT'].includes(error.attempts[0].code), `unexpected attempt code ${error.attempts[0].code}`);
        return true;
      },
    );
    assert.equal(requests, 0);
  } finally {
    await close(fixture.server);
  }
});

test('a provider cross-origin redirect is rejected before another request or credential', async () => {
  let redirected = 0;
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const elsewhere = await listen((req, res) => { redirected += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"markdown":"stolen"}'); });
  const crawl = await listen((req, res) => { res.writeHead(307, { location: `${elsewhere.url}/steal` }); res.end(); });
  try {
    await assert.rejects(fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'UNSAFE_DESTINATION');
      assert.doesNotMatch(error.message + JSON.stringify(error.attempts), /test-token/);
      return true;
    });
    assert.equal(redirected, 0);
  } finally {
    await close(target.server);
    await close(elsewhere.server);
    await close(crawl.server);
  }
});

test('a trusted provider endpoint keeps working across a same-origin redirect', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => {
    if (req.url === '/crawl') { res.writeHead(303, { location: '/next' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ results: [{ url: `${target.url}/page`, markdown: '# Redirected answer' }] }));
  });
  try {
    const { record } = await fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.equal(record.provider, 'crawl4ai');
    assert.match(record.text, /Redirected answer/);
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('a redirect chain over the hop limit fails deterministically', async () => {
  const fixture = await listen((req, res) => {
    const hop = Number(new URL(req.url, 'http://fixture').pathname.slice(2) || 0);
    res.writeHead(302, { location: `/h${hop + 1}` });
    res.end();
  });
  try {
    await assert.rejects(fetchResearch(`${fixture.url}/h0`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'TOO_MANY_REDIRECTS');
      return true;
    });
  } finally {
    await close(fixture.server);
  }
});

test('a stalled provider times out and the connection is closed', async () => {
  let markClosed;
  const closed = new Promise((resolve) => { markClosed = resolve; });
  const target = await listen((req) => { req.on('close', () => markClosed()); });
  try {
    const started = Date.now();
    await assert.rejects(fetchResearch(`${target.url}/slow`, { allowPrivateNetwork: true, timeoutMs: 150, crawl4aiUrl: '', enablePlaywright: false }), (error) => {
      assert.equal(error.code, 'PROVIDER_UNAVAILABLE');
      assert.equal(error.attempts[0].code, 'TIMEOUT');
      return true;
    });
    await Promise.race([closed, new Promise((resolve, reject) => setTimeout(() => reject(new Error('connection stayed open')), 2000))]);
    assert.ok(Date.now() - started < 5000);
  } finally {
    await close(target.server);
  }
});

test('malformed provider JSON stays credential-safe and bounded', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"oops": "sup3rsecret-token"');
  });
  try {
    await assert.rejects(fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      const attempts = error.attempts.find((attempt) => attempt.provider === 'crawl4ai');
      assert.equal(attempts.code, 'MALFORMED_JSON');
      assert.doesNotMatch(error.message + JSON.stringify(error.attempts), /sup3rsecret-token|test-token/);
      return true;
    });
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('citations mask sensitive query values but keep the rest of the identity', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ results: [{ url: `http://alice:sup3rsecret@127.0.0.1:${new URL(target.url).port}/page?page=2&token=sup3rsecret&key=sup3rsecret&api-key=sup3rsecret&code=sup3rsecret`, markdown: '# Answer' }] }));
  });
  try {
    const { record } = await fetchResearch(`${target.url}/page?page=2&token=sup3rsecret&key=sup3rsecret&api-key=sup3rsecret&code=sup3rsecret`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.match(record.citation.url, /page=2/);
    for (const field of [record.url, record.title, record.citation.url, record.citation.title]) {
      assert.doesNotMatch(field, /sup3rsecret|alice@/);
    }
    assert.match(record.citation.url, /token=/);
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('a trusted provider endpoint preserves method, body and credentials on 307 and 308', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  try {
    for (const status of [307, 308]) {
      const crawl = await listen(async (req, res) => {
        if (req.url === '/crawl') { res.writeHead(status, { location: '/next' }); res.end(); return; }
        assert.equal(req.method, 'POST', String(status));
        assert.equal(req.headers.authorization, 'Bearer test-token');
        let body = '';
        for await (const chunk of req) body += chunk;
        assert.deepEqual(JSON.parse(body).urls, [`${target.url}/page`]);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ results: [{ url: `${target.url}/page`, markdown: '# Preserved' }] }));
      });
      try {
        const { record } = await fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
        assert.match(record.text, /Preserved/);
      } finally {
        await close(crawl.server);
      }
    }
  } finally {
    await close(target.server);
  }
});

test('a gated status survives an oversized or stalled body without escalating', async () => {
  let crawlRequests = 0;
  const crawl = await listen((req, res) => { crawlRequests += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  const oversized = await listen((req, res) => { res.on('error', () => {}); res.writeHead(401); res.write(Buffer.alloc(4096, 'x')); res.end(); });
  const stalled = await listen((req, res) => { res.writeHead(403); res.flushHeaders(); });
  try {
    for (const target of [oversized, stalled]) {
      const started = Date.now();
      await assert.rejects(fetchResearch(`${target.url}/gated`, { allowPrivateNetwork: true, maxBytes: 1024, timeoutMs: 2000, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
        assert.equal(error.code, 'GATED_DESTINATION');
        return true;
      });
      assert.ok(Date.now() - started < 1500);
    }
    assert.equal(crawlRequests, 0);
  } finally {
    await close(oversized.server);
    await close(stalled.server);
    await close(crawl.server);
  }
});

test('reports provider exhaustion without leaking credentials', async () => {
  const target = await listen((req, res) => {
    res.writeHead(503);
    res.end('no');
  });
  try {
    await assert.rejects(fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${target.url}/crawl`, crawl4aiToken: 'secret-token', enablePlaywright: false }), (error) => {
      assert.equal(error.code, 'PROVIDER_UNAVAILABLE');
      assert.doesNotMatch(error.message + JSON.stringify(error.attempts), /secret-token/);
      return true;
    });
  } finally {
    await close(target.server);
  }
});

test('Crawl4AI object markdown becomes text, never [object Object]', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, results: [{ url: `${target.url}/page`, success: true, markdown: { raw_markdown: '# Object answer', fit_markdown: null } }] }));
  });
  try {
    const { record } = await fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.equal(record.text, '# Object answer');
    assert.doesNotMatch(record.text, /\[object Object\]/);
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('Crawl4AI skips malformed entries and falls back to markdown object fields', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: true, results: [{ url: 'about:blank' }, { url: `${target.url}/page`, success: true, markdown: { fit_markdown: '# Fit answer', raw_markdown: '' } }] }));
  });
  try {
    const { record } = await fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.equal(record.text, '# Fit answer');
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('Crawl4AI failures and mismatched sources are not evidence', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const responses = [
    [{ code: 'PROVIDER_FAILED' }, { success: false, results: [] }],
    [{ code: 'PROVIDER_FAILED' }, { error: 'boom', success: true, results: [{ url: `${target.url}/page`, success: true, markdown: '# Ok' }] }],
    [{ code: 'URL_MISMATCH' }, { success: true, results: [{ url: 'http://other.invalid/x', success: true, markdown: '# Other' }] }],
    [{ code: 'EMPTY_CONTENT' }, { success: true, results: [] }],
    [{ code: 'PROVIDER_FAILED' }, { success: true, results: [{ url: `${target.url}/page`, success: false, markdown: '# Failed' }] }],
    [{ code: 'PROVIDER_FAILED' }, { success: true, results: [{ url: `${target.url}/page`, success: true, error: 'boom', markdown: '# Looks fine' }] }],
    [{ code: 'CHALLENGE_PAGE' }, { success: true, results: [{ url: `${target.url}/page`, success: true, markdown: 'Just a moment... checking your browser' }] }],
    [{ code: 'GATED_DESTINATION' }, { success: true, results: [{ url: `${target.url}/page`, success: false, status_code: 429, markdown: '# Secret' }] }],
    [{ code: 'GATED_DESTINATION' }, { success: false, results: [{ url: `${target.url}/page`, success: false, status_code: 401, markdown: '# Secret' }] }],
    [{ code: 'GATED_DESTINATION' }, { success: true, results: [{ url: `${target.url}/other`, error: 'authentication required' }, { url: `${target.url}/page`, success: true, markdown: '# Ok' }] }],
    [{ code: 'GATED_DESTINATION' }, { status: 429, success: true, results: [{ url: `${target.url}/page`, success: true, markdown: '# Ok' }] }],
    [{ code: 'GATED_DESTINATION' }, { status_code: 429, success: true, results: [{ url: `${target.url}/page`, success: true, markdown: '# Ok' }] }],
    [{ code: 'GATED_DESTINATION' }, { success: true, results: [{ url: `${target.url}/page`, success: true, html: '<form action="/enter"><input type="password"><button>Enter</button></form><p>Welcome back</p>', markdown: '' }] }],
  ];
  try {
    for (const [expected, payload] of responses) {
      const crawl = await listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); });
      try {
        await assert.rejects(fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
          assert.equal(error.attempts.find((attempt) => attempt.provider === 'crawl4ai').code, expected.code);
          return true;
        });
      } finally {
        await close(crawl.server);
      }
    }
  } finally {
    await close(target.server);
  }
});

test('HTTP responses are classified instead of trusted', async () => {
  const pages = {
    '/login': { type: 'text/html', body: '<html><body><form action="/session"><input type="password" name="password"><button>Sign in</button></form></body></html>' },
    '/shell': { type: 'text/html', body: '<html><body><div id="root"></div><script src="/app.js"></script></body></html>' },
    '/shell-titled': { type: 'text/html', body: '<html><head><title>My App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>' },
    '/rtf': { type: 'application/rtf', body: '{\\rtf1\\ansi Hello}' },
    '/title-token': { type: 'text/html', body: '<html><head><title>Docs https://example.com/path?token=secretvalue&amp;page=2</title></head><body><p>Ordinary documentation prose for readers.</p></body></html>' },
    '/pdf-plain': { type: 'text/plain', body: `%PDF-1.4 ${'x'.repeat(100)}` },
    '/challenge': { type: 'text/html', body: '<html><body><p>Just a moment...</p></body></html>' },
    '/binary': { type: 'application/pdf', body: '%PDF-1.4 binary payload' },
    '/short': { type: 'text/html', body: '<html><body><p>ok</p></body></html>' },
    '/api': { type: 'application/json', body: '{"title":"API","text":"structured answer"}' },
    '/error': { type: 'application/json', body: '{"error":"unauthorized","message":"token expired"}' },
    '/continue-page': { type: 'text/html', body: '<html><head><title>Continue</title></head><body><p>Continue reading the story of the harbour town and its lighthouse.</p></body></html>' },
    '/empty-json': { type: 'application/json', body: '{}' },
    '/empty-results': { type: 'application/json', body: '{"results":[]}' },
    '/rate-array': { type: 'application/json', body: '[{"status":429,"message":"too many requests"}]' },
    '/pdf-json': { type: 'application/json', body: '%PDF-1.4 not json payload' },
    '/results-gated': { type: 'application/json', body: '{"results":[{"status_code":429,"error":"rate limited"}]}' },
    '/errors-rate': { type: 'application/json', body: '{"errors":[{"message":"Rate limit exceeded"}]}' },
    '/status-rate': { type: 'application/json', body: '{"status":"rate_limited","message":"Retry later"}' },
    '/status403': { type: 'application/json', body: '{"status_code":403,"content":"Private account dashboard"}' },
    '/pdf-empty': { type: 'application/pdf', body: '' },
    '/wasm': { type: 'application/wasm', body: Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) },
    '/captcha-required': { type: 'text/html', body: '<html><body><p>Captcha required. Please complete the check to continue.</p></body></html>' },
    '/captcha-please': { type: 'text/html', body: '<html><body><p>Please complete the CAPTCHA to continue.</p></body></html>' },
    '/login-read-long': { type: 'text/html', body: `<html><head><title>Story</title></head><body><p>${'Article prose. '.repeat(50)} Log in to read the full story.</p></body></html>` },
    '/login-form-long': { type: 'text/html', body: `<html><body><form action="/enter"><button>Sign in to continue</button></form><p>${'Quarterly prose. '.repeat(60)}</p></body></html>` },
    '/sso-long': { type: 'text/html', body: `<html><head><title>Sign in</title></head><body><a href="/sso/login">Sign in with your organization</a><p>${'Account access information. '.repeat(40)}</p></body></html>` },
    '/oauth-long': { type: 'text/html', body: `<html><head><title>Welcome</title></head><body><form action="/oauth"><button>Continue with Google</button></form><p>${'Account information. '.repeat(40)}</p></body></html>` },
    '/verify-long': { type: 'text/html', body: `<html><head><title>Welcome</title></head><body><p>Verify you are human to continue. ${'Please wait a moment. '.repeat(40)}</p></body></html>` },
    '/signin-link-long': { type: 'text/html', body: `<html><head><title>Welcome</title></head><body><a href="/login">Sign in</a><p>${'Account information. '.repeat(40)}</p></body></html>` },
    '/challenge-long': { type: 'text/html', body: `<html><body><p>${'Just a moment. Checking your browser. Verify you are human. '.repeat(15)}</p></body></html>` },
    '/vendor': { type: 'application/vnd.api+json', body: '{"data":{"id":"1"}}' },
    '/png': { type: 'text/html', body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
    '/login-long': { type: 'text/html', body: `<html><body><form action="/session"><input type="password"><button>Sign in</button></form><p>${'Terms and help copy. '.repeat(40)}</p></body></html>` },
    '/shell-loading': { type: 'text/html', body: '<html><body><div id="root">Loading...</div><script src="/app.js"></script></body></html>' },
    '/shell-inline': { type: 'text/html', body: '<html><body><div>Loading...</div><script>boot()</script></body></html>' },
    '/article': { type: 'text/html', body: `<html><head><title>The challenge of scaling</title></head><body><p>${'A long article about bot defense and captcha widgets; just a moment of patience. '.repeat(30)}</p></body></html>` },
    '/json-empty-errors': { type: 'application/json', body: '{"errors":[],"data":{"rows":[1]}}' },
    '/docs-demo': { type: 'text/html', body: `<html><body><input type="password"><p>${'Documentation prose. '.repeat(80)}</p></body></html>` },
    '/shell-header': { type: 'text/html', body: '<html><body><header>MyApp</header><div>Loading...</div><script src="/app.js"></script></body></html>' },
    '/xls': { type: 'application/vnd.ms-excel', body: 'binary spreadsheet payload' },
    '/docx': { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body: 'PK\x03\x04binary document payload' },
    '/docx-plain': { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body: 'plain document payload without magic bytes' },
    '/xlsx-plain': { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'plain spreadsheet payload without magic bytes' },
    '/title-challenge-long': { type: 'text/html', body: `<html><head><title>Just a moment in history</title></head><body><p>${'A long essay paragraph. '.repeat(40)}</p></body></html>` },
    '/article-verify-mention': { type: 'text/html', body: `<html><head><title>Bot defense compared</title></head><body><p>${'Modern bot defense layers explained in detail. '.repeat(30)} The dialog asks you to verify you are human before commenting.</p></body></html>` },
    '/title-challenge-short': { type: 'text/html', body: '<html><head><title>Just a moment...</title></head><body><p>Please wait while we check your browser.</p></body></html>' },
    '/error-array': { type: 'application/json', body: '[{"error":"not found","status":404}]' },
    '/idp-login': { type: 'text/html', body: '<html><body><form action="/sso"><button>Continue to sign in</button></form><p>Use your organization account to continue.</p></body></html>' },
    '/login-no-keyword': { type: 'text/html', body: `<html><body><form action="/enter"><input type="password"><button>Enter</button></form><p>${'Quarterly report prose without any hint words. '.repeat(30)}</p></body></html>` },
    '/login-noform': { type: 'text/html', body: `<html><body><h1>Sign in</h1><input type="password">${'Legal copy. '.repeat(200)}</body></html>` },
  };
  let crawlRequests = 0;
  const fixture = await listen((req, res) => {
    if (req.url === '/pdf-split') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('%P');
      setTimeout(() => { res.end(`DF-1.4 ${'x'.repeat(100)}`); }, 25);
      return;
    }
    const page = pages[req.url] || pages['/short'];
    res.writeHead(200, { 'content-type': page.type });
    res.end(page.body);
  });
  const crawl = await listen(async (req, res) => {
    crawlRequests += 1;
    let body = '';
    for await (const chunk of req) body += chunk;
    const requested = JSON.parse(body).urls[0];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ results: [{ url: requested, markdown: '# Rendered shell' }] }));
  });
  try {
    await assert.rejects(fetchResearch(`${fixture.url}/login`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    assert.equal(crawlRequests, 0);
    const shell = await fetchResearch(`${fixture.url}/shell`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.equal(shell.record.provider, 'crawl4ai');
    assert.equal(shell.attempts[0].code, 'JS_SHELL');
    await assert.rejects(fetchResearch(`${fixture.url}/shell-titled`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'JS_SHELL');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/rtf`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    assert.match(shell.record.text, /Rendered shell/);
    const crawlHitsBeforeChallenge = crawlRequests;
    await assert.rejects(fetchResearch(`${fixture.url}/challenge`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'CHALLENGE_PAGE');
      return true;
    });
    assert.equal(crawlRequests, crawlHitsBeforeChallenge);
    await assert.rejects(fetchResearch(`${fixture.url}/login-long`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    const loadingShell = await fetchResearch(`${fixture.url}/shell-loading`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.equal(loadingShell.attempts[0].code, 'JS_SHELL');
    assert.equal(loadingShell.record.provider, 'crawl4ai');
    await assert.rejects(fetchResearch(`${fixture.url}/binary`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    const crawlHitsBeforeBinary = crawlRequests;
    await assert.rejects(fetchResearch(`${fixture.url}/binary`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    assert.equal(crawlRequests, crawlHitsBeforeBinary);
    const article = await fetchResearch(`${fixture.url}/article`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(article.record.provider, 'http');
    const verifyMention = await fetchResearch(`${fixture.url}/article-verify-mention`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(verifyMention.record.provider, 'http');
    const titleLong = await fetchResearch(`${fixture.url}/title-challenge-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(titleLong.record.provider, 'http');
    assert.match(titleLong.record.title, /Just a moment in history/);
    const crawlHitsBeforeTitle = crawlRequests;
    await assert.rejects(fetchResearch(`${fixture.url}/title-challenge-short`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'CHALLENGE_PAGE');
      return true;
    });
    assert.equal(crawlRequests, crawlHitsBeforeTitle);
    const emptyErrors = await fetchResearch(`${fixture.url}/json-empty-errors`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(emptyErrors.record.provider, 'http');
    const docsDemo = await fetchResearch(`${fixture.url}/docs-demo`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(docsDemo.record.provider, 'http');
    await assert.rejects(fetchResearch(`${fixture.url}/shell-header`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'JS_SHELL');
      return true;
    });
    const inlineShell = await assert.rejects(fetchResearch(`${fixture.url}/shell-inline`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'JS_SHELL');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/idp-login`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/login-no-keyword`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/login-noform`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    for (const path of ['/xls', '/docx', '/docx-plain', '/xlsx-plain']) {
      await assert.rejects(fetchResearch(`${fixture.url}${path}`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
        assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT', path);
        return true;
      });
    }
    await assert.rejects(fetchResearch(`${fixture.url}/error-array`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'PROVIDER_FAILED');
      return true;
    });
    const short = await fetchResearch(`${fixture.url}/short`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(short.record.text, 'ok');
    const api = await fetchResearch(`${fixture.url}/api`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(api.record.text, 'structured answer');
    const vendor = await fetchResearch(`${fixture.url}/vendor`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.match(vendor.record.text, /"data"/);
    await assert.rejects(fetchResearch(`${fixture.url}/error`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      assert.equal(error.attempts[0].code, 'GATED_DESTINATION');
      return true;
    });
    const continuePage = await fetchResearch(`${fixture.url}/continue-page`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(continuePage.record.provider, 'http');
    await assert.rejects(fetchResearch(`${fixture.url}/empty-json`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'EMPTY_CONTENT');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/empty-results`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'EMPTY_CONTENT');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/rate-array`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      assert.equal(error.attempts[0].code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/pdf-json`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/results-gated`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/errors-rate`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/status-rate`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/status403`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/pdf-empty`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/wasm`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/captcha-required`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'CHALLENGE_PAGE');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/captcha-please`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'CHALLENGE_PAGE');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/login-read-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    const repeated = await fetchResearch(`${fixture.url}/short?token=a&token=b&x=1`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(repeated.record.url.split('token=').length - 1, 2);
    assert.equal(repeated.record.url.includes('token=a'), false);
    await assert.rejects(fetchResearch(`${fixture.url}/pdf-split`, { allowPrivateNetwork: true, maxBytes: 16, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/login-form-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/sso-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/oauth-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/verify-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'CHALLENGE_PAGE');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/signin-link-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      return true;
    });
    await assert.rejects(fetchResearch(`${fixture.url}/challenge-long`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'CHALLENGE_PAGE');
      return true;
    });
    const crawlHitsBeforeOversize = crawlRequests;
    await assert.rejects(fetchResearch(`${fixture.url}/binary`, { allowPrivateNetwork: true, maxBytes: 16, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    assert.equal(crawlRequests, crawlHitsBeforeOversize);
    const crawlHitsBeforePlainPdf = crawlRequests;
    await assert.rejects(fetchResearch(`${fixture.url}/pdf-plain`, { allowPrivateNetwork: true, maxBytes: 16, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.code, 'UNSUPPORTED_FORMAT');
      return true;
    });
    assert.equal(crawlRequests, crawlHitsBeforePlainPdf);
    const titled = await fetchResearch(`${fixture.url}/title-token`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(titled.record.title.includes('secretvalue'), false);
    assert.equal(titled.record.citation.title.includes('secretvalue'), false);
    assert.match(titled.record.citation.title, /<redacted>/);
    await assert.rejects(fetchResearch(`${fixture.url}/png`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.attempts[0].code, 'UNSUPPORTED_FORMAT');
      return true;
    });
  } finally {
    await close(fixture.server);
    await close(crawl.server);
  }
});

test('a successful fallback keeps the earlier failed attempts', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ results: [{ url: `${target.url}/page`, markdown: '# Fallback answer' }] }));
  });
  try {
    const result = await collect([`${target.url}/page`], { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' });
    assert.equal(result.records[0].provider, 'crawl4ai');
    assert.deepEqual(result.records[0].attempts.map((attempt) => [attempt.provider, attempt.code]), [['http', 'HTTP_ERROR']]);
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('duplicate aliases resolve to the merged record and bounding reports omissions', () => {
  const merged = deduplicate([
    { url: 'https://example.test/a', title: 'A', text: 'same', provider: 'http', attempts: [] },
    { url: 'https://example.test/b', title: 'B', text: 'same', provider: 'crawl4ai', attempts: [{ provider: 'crawl4ai', code: 'EMPTY_CONTENT' }] },
    { url: 'https://example.test/b', title: 'B', text: 'other', provider: 'playwright', attempts: [] },
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].providers, ['http', 'crawl4ai']);
  assert.deepEqual(merged[0].duplicateUrls, ['https://example.test/b']);
  assert.equal(merged[0].attempts.length, 0); // /b attempts stay with /b; only the retained URL's chain is reported
  assert.equal(merged[1].provider, 'playwright');
  const bounded = boundContext([{ url: 'https://example.test/1', text: 'one' }, { url: 'https://example.test/2', text: 'two' }], { maxResults: 1, maxChars: 100 });
  assert.equal(bounded.records.length, 1);
  assert.equal(bounded.omitted, 1);
  assert.equal(bounded.truncated, false);
});

test('bounding reports clipping and omission consistently', () => {
  const two = [{ url: 'https://example.test/1', text: 'abcde' }, { url: 'https://example.test/2', text: 'x' }];
  const overUrl = boundContext(two, { maxResults: 5, maxChars: 5 });
  assert.equal(overUrl.records.length, 0);
  assert.equal(overUrl.truncated, false);
  assert.equal(overUrl.omitted, 2);
  const clipped = boundContext(two, { maxResults: 5, maxChars: 46 });
  assert.equal(clipped.truncated, true);
  // Fair share: first record gets half the remaining text budget so the
  // second record is not starved (was greedy 'abc…' before PDS09-B).
  assert.equal(clipped.records[0].text, 'a…');
  const titled = [{ url: 'https://example.test/1', text: 'abcde', title: 'a very long title here', citation: { url: 'https://example.test/1', title: 'a very long title here' } }];
  const titleBounded = boundContext(titled, { maxResults: 5, maxChars: 10 });
  assert.equal(titleBounded.records.length, 0);
  assert.equal(titleBounded.omitted, 1);
  const titleFit = boundContext(titled, { maxResults: 5, maxChars: 140 });
  assert.equal(JSON.stringify(titleFit.records[0]).length <= 140, true);
});

test('rankRecords promotes exact repo and versioned docs, keeps order otherwise', () => {
  const rec = (url, title = '', text = 'body') => ({ url, title, text, citation: { url, title } });
  const landing = rec('https://github.com/sinclair/typebox', 'GitHub repo');
  const pinned = rec('https://unpkg.com/@sinclair/typebox@0.28.15/build/cjs/typebox.d.ts', 'typebox.d.ts', 'exports for 0.28.15');
  const other = rec('https://example.test/other', 'Other');
  // Versioned-docs intent: pinned artifact (version in URL/text) beats landing page.
  assert.deepEqual(rankRecords([landing, pinned, other], 'TypeBox 0.28.15 Value API').map((r) => r.url), [pinned.url, landing.url, other.url]);
  // Exact-repo intent: owner/repo slug first.
  const exact = rec('https://github.com/darkrei08/pi-data-search', 'pi-data-search');
  const wrong = rec('https://github.com/someone-else/wizard-ai', 'Wizard AI');
  assert.deepEqual(rankRecords([wrong, exact], 'darkrei08/pi-data-search extension').map((r) => r.url), [exact.url, wrong.url]);
  // No intent signals: discovery order preserved verbatim.
  assert.deepEqual(rankRecords([landing, other], 'some general question').map((r) => r.url), [landing.url, other.url]);
  assert.deepEqual(rankRecords([other], '').map((r) => r.url), [other.url]);
});

test('collect parallel pool preserves input order and attempts accounting (#10)', async () => {
  let hits = 0;
  const fixture = await listen((req, res) => {
    hits += 1;
    const n = new URL(req.url, 'http://x').pathname.slice(1);
    setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<html><title>page ${n}</title><body>body ${n}</body></html>`); }, 120);
  });
  try {
    const urls = [0, 1, 2, 3, 4].map((n) => `${fixture.url}/${n}`);
    const started = performance.now();
    const parallel = await collect(urls, { allowPrivateNetwork: true, crawl4aiUrl: '', concurrency: 5 });
    const elapsed = performance.now() - started;
    assert.equal(hits, 5);
    assert.equal(parallel.status, 'complete');
    assert.deepEqual(parallel.records.map((r) => r.title), ['page 0', 'page 1', 'page 2', 'page 3', 'page 4']);
    assert.ok(elapsed < 400, `parallel wall ${elapsed}ms must beat sequential ~600ms`);
    assert.equal(parallel.records.reduce((sum, r) => sum + r.attempts.length + 1, 0), 5);
  } finally {
    await close(fixture.server);
  }
});

test('boundContext preserves deep numbers when clipping (q7/PDS09-D)', () => {
  const deep = `filler ${'word '.repeat(400)}stars 1,234 downloads 987654 rating 4.5`;
  const records = [
    { url: 'https://example.test/a', title: 'A', text: deep, citation: { url: 'https://example.test/a', title: 'A' } },
    { url: 'https://example.test/b', title: 'B', text: 'second body', citation: { url: 'https://example.test/b', title: 'B' } },
  ];
  const bounded = boundContext(records, { maxResults: 5, maxChars: 900 });
  assert.equal(bounded.records.length, 2);
  assert.match(bounded.records[0].text, /\[numbers: [^\]]*1,234/);
  assert.ok(JSON.stringify(bounded.records).length <= 900);
});

test('collect reports sufficiency verdicts (PDS09-D)', async () => {
  const fixture = await listen((req, res) => {
    if (req.url === '/ok') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><title>ok</title><body>fine</body></html>'); }
    else { res.writeHead(503); res.end('no'); }
  });
  try {
    const good = await collect([`${fixture.url}/ok`], { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(good.status, 'complete');
    assert.equal(good.sufficiency.verdict, 'sufficient');
    const mixed = await collect([`${fixture.url}/ok`, `${fixture.url}/bad`], { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(mixed.sufficiency.verdict, 'partial');
    assert.ok(mixed.sufficiency.reasons.includes('failures'));
    const none = await collect([`${fixture.url}/bad`], { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(none.sufficiency.verdict, 'insufficient');
  } finally {
    await close(fixture.server);
  }
});

test('source freshness uses provider dates and retrieval stays separate', async () => {
  const fixture = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' });
    res.end('<html><body><p>dated page</p></body></html>');
  });
  try {
    const { record } = await fetchResearch(`${fixture.url}/dated`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(record.freshness.status, 'stale');
    assert.equal(record.retrieval.ageDays, 0);
  } finally {
    await close(fixture.server);
  }
});

test('Playwright payloads are validated like any other provider', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const responses = [
    [{ code: 'URL_MISMATCH' }, { url: 'http://other.invalid/x', text: '# Other' }],
    [{ code: 'EMPTY_CONTENT' }, { url: '', text: '' }],
    [{ code: 'PROVIDER_FAILED' }, { error: 'boom', text: '# Looks like text' }],
    [{ code: 'CHALLENGE_PAGE' }, { url: '', text: 'Just a moment... checking your browser, verify you are human' }],
    [{ code: 'GATED_DESTINATION' }, { url: '', text: 'Log in to continue' }],
    [{ code: 'GATED_DESTINATION' }, { url: '', title: 'Login', text: 'Authentication required' }],
    [{ code: 'GATED_DESTINATION' }, { url: '', title: 'Sign In', text: 'Continue with Google' }],
    [{ code: 'GATED_DESTINATION' }, { url: '', status_code: 403, text: '# Secret' }],
    [{ code: 'GATED_DESTINATION' }, { url: '', status_code: '429', text: '# Secret' }],
    [{ code: 'PROVIDER_FAILED' }, { url: '', status_code: '500', text: '# Secret' }],
  ];
  try {
    for (const [expected, payload] of responses) {
      const browser = await listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); });
      try {
        await assert.rejects(fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: '', playwrightUrl: `${browser.url}/scrape`, enablePlaywright: true }), (error) => {
          assert.equal(error.attempts.find((attempt) => attempt.provider === 'playwright').code, expected.code);
          return true;
        });
      } finally {
        await close(browser.server);
      }
    }
  } finally {
    await close(target.server);
  }
});

test('evidence text is redacted like titles and URLs', async () => {
  const fixture = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Doc</title></head><body><p>See https://x.test/docs?api_key=secretvalue and ?token=abc123 for details</p></body></html>');
  });
  try {
    const { record } = await fetchResearch(`${fixture.url}/docs`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.doesNotMatch(record.text, /secretvalue|abc123/);
    assert.match(record.text, /<redacted>/);
  } finally {
    await close(fixture.server);
  }
});

test('Playwright results without a matching source URL are rejected', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  try {
    for (const payload of [{ text: '# Hi' }, { url: 'not a url', text: '# Hi' }]) {
      const browser = await listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); });
      try {
        await assert.rejects(fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: '', playwrightUrl: `${browser.url}/scrape`, enablePlaywright: true }), (error) => {
          assert.equal(error.attempts.find((attempt) => attempt.provider === 'playwright').code, 'URL_MISMATCH');
          return true;
        });
      } finally {
        await close(browser.server);
      }
    }
  } finally {
    await close(target.server);
  }
});

test('Crawl4AI single result without a source URL is rejected, not guessed', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ results: [{ markdown: '# Hi' }] })); });
  try {
    await assert.rejects(fetchResearch(`${target.url}/page`, { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token' }), (error) => {
      assert.equal(error.attempts.find((attempt) => attempt.provider === 'crawl4ai').code, 'URL_MISMATCH');
      return true;
    });
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('collect bounds serialized failures inside the output budget', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  try {
    const urls = Array.from({ length: 40 }, (_, index) => `${target.url}/missing-${index}`);
    const result = await collect(urls, { allowPrivateNetwork: true, timeoutMs: 200, crawl4aiUrl: '', maxChars: 600 });
    assert.equal(result.records.length, 0);
    assert.ok(result.failures.length < 40, 'failures must be bounded');
    assert.ok(JSON.stringify(result).length <= 600, `serialized ${JSON.stringify(result).length} exceeds budget`);
    assert.ok(result.omitted > 0);
  } finally {
    await close(target.server);
  }
});

test('boundContext reports truncation when only the title is clipped', () => {
  const longTitle = 'x'.repeat(100);
  const bounded = boundContext([{ url: 'https://example.test/a', title: longTitle, text: 'hi', citation: { url: 'https://example.test/a', title: longTitle } }], { maxChars: 160 });
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.records[0].title.length < longTitle.length);
});

test('HTTP redirect keeps requested URL provenance beside the final citation', async () => {
  const fixture = await listen((req, res) => {
    if (req.url === '/old') { res.writeHead(302, { location: '/page' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Page</title></head><body><p>Redirected content</p></body></html>');
  });
  try {
    const { record } = await fetchResearch(`${fixture.url}/old`, { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.match(record.citation.url, /\/page$/);
    assert.equal(record.requestedUrl, `${fixture.url}/old`);
  } finally {
    await close(fixture.server);
  }
});

test('collect keeps a clipped record and a failure together inside the budget', async () => {
  const fixture = await listen((req, res) => {
    if (req.url === '/missing') { res.writeHead(503); res.end('unavailable'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<html><head><title>Doc</title></head><body><p>${'word '.repeat(120)}</p></body></html>`);
  });
  try {
    const result = await collect([`${fixture.url}/doc`, `${fixture.url}/missing`], { allowPrivateNetwork: true, timeoutMs: 300, crawl4aiUrl: '', maxChars: 2000 });
    assert.equal(result.records.length, 1);
    assert.equal(result.failures.length, 1);
    assert.ok(Buffer.byteLength(JSON.stringify(result, null, 2), 'utf8') <= 2000, 'emitted indented JSON exceeds byte budget');
  } finally {
    await close(fixture.server);
  }
});

test('boundContext charges JSON escaping against the budget', () => {
  const bounded = boundContext([{ url: 'https://example.test/1', text: '"'.repeat(200) }], { maxChars: 120 });
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.records.length, 1);
  assert.ok(JSON.stringify(bounded.records[0]).length <= 120, `record serialized ${JSON.stringify(bounded.records[0]).length} exceeds budget`);
});

// --- Wave 3 / PDS-04 budget module ---

async function budgetFixture() {
  const state = { hits: 0 };
  const fixture = await listen((req, res) => {
    state.hits += 1;
    if (req.url === '/slow') {
      setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><head><title>Slow</title></head><body><p>Slow but real article body text with enough prose to pass extraction gates for testing purposes here.</p></body></html>'); }, 400);
      return;
    }
    if (req.url === '/missing' || req.url === '/missing2') { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<html><head><title>Not found</title></head><body><p>missing</p></body></html>'); return; }
    if (req.url === '/unicode') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<html><head><title>Caf\u00e9 \u2603</title></head><body><p>${'Caf\u00e9 \u2603 d\u00e9j\u00e0 vu na\u00efve fa\u00e7ade r\u00e9sum\u00e9. '.repeat(12)}</p></body></html>`);
      return;
    }
    if (req.url === '/secrets') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Doc</title></head><body><p>Header Authorization: Bearer synthetic-token-123 and api_key=syntheticsecret99 plus https://x.test/a%3Ftoken%3Dsyntheticenc99 and password rotation policy prose for practitioners. Payload {"token":"syntheticjson99","message":"hello"} and https://x.test/blob?X-Amz-Signature=syntheticsig99&X-Amz-Credential=AKIASYNTHETIC end.</p></body></html>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Doc</title></head><body><p>Documentation prose that is long enough to be extracted as article text for this test fixture purpose.</p></body></html>');
  });
  return { ...fixture, state, close: () => close(fixture.server) };
}

test('budget module measures emitted indented JSON in UTF-8 bytes', async () => {
  const { serializedBytes, createBudget } = await import('../skills/pi-data-search/bin/budget.mjs');
  const value = { records: [], note: 'caf\u00e9 \u2603' };
  assert.equal(serializedBytes(value), Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8'));
  const budget = createBudget({ deadlineMs: 25 });
  assert.ok(budget.remainingMs() > 0 && budget.remainingMs() <= 25);
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.ok(budget.remainingMs() <= 0);
  assert.equal(budget.exhausted(), true);
  assert.equal(createBudget({ deadlineMs: 0 }).exhausted(), true);
});

test('BUD-01 failed research keeps status failed when every failure is omitted', async () => {
  const fixture = await budgetFixture();
  try {
    const result = await collect([`${fixture.url}/missing`, `${fixture.url}/missing2`], { allowPrivateNetwork: true, timeoutMs: 300, crawl4aiUrl: '', maxChars: 10 });
    assert.equal(result.status, 'failed');
    assert.ok(result.code);
    assert.equal(result.records.length, 0);
    assert.ok(result.omittedFailures >= 2, `omittedFailures=${result.omittedFailures}`);
    assert.equal(result.omitted, result.omittedRecords + result.omittedFailures);
    assert.equal(result.truncated, true);
  } finally { await fixture.close(); }
});

test('BUD-01 CLI exits 1 on fully failed research even with tiny budget', async () => {
  const fixture = await budgetFixture();
  try {
    const run = spawnSync(process.execPath, [cli, '--url', `${fixture.url}/missing`, '--json', '--max-chars', '10'], { encoding: 'utf8', env: { ...process.env, RESEARCH_ALLOW_PRIVATE_NETWORK: '1' } });
    assert.notEqual(run.status, 0, `stdout=${run.stdout} stderr=${run.stderr}`);
    assert.equal(JSON.parse(run.stdout).status, 'failed');
    const plain = spawnSync(process.execPath, [cli, '--url', `${fixture.url}/missing`, '--max-chars', '10'], { encoding: 'utf8', env: { ...process.env, RESEARCH_ALLOW_PRIVATE_NETWORK: '1' } });
    assert.notEqual(plain.status, 0);
    assert.match(plain.stdout, /\[status\] failed /);
  } finally { await fixture.close(); }
});

test('BUD-02 emitted indented JSON fits byte budget with unicode content', async () => {
  const fixture = await budgetFixture();
  try {
    const result = await collect([`${fixture.url}/unicode`], { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', maxChars: 350 });
    const bytes = Buffer.byteLength(JSON.stringify(result, null, 2), 'utf8');
    assert.ok(bytes <= 350, `emitted ${bytes} bytes > 350`);
    assert.equal(result.status, 'complete');
  } finally { await fixture.close(); }
});

test('BUD-04 global deadline aborts slow provider and reports budget_exhausted', async () => {
  const fixture = await budgetFixture();
  try {
    const started = Date.now();
    const result = await collect([`${fixture.url}/slow`], { allowPrivateNetwork: true, timeoutMs: 5000, crawl4aiUrl: '', deadlineMs: 90, maxChars: 4000 });
    assert.ok(Date.now() - started < 1500, `elapsed ${Date.now() - started}ms`);
    assert.equal(result.status, 'budget_exhausted');
    assert.equal(result.records.length, 0);
  } finally { await fixture.close(); }
});

test('BUD-04 maxAttempts stops new attempts with accurate skipped count', async () => {
  const fixture = await budgetFixture();
  try {
    const urls = [`${fixture.url}/missing`, `${fixture.url}/missing2`, `${fixture.url}/doc`];
    const result = await collect(urls, { allowPrivateNetwork: true, timeoutMs: 300, crawl4aiUrl: '', maxAttempts: 1, maxChars: 8000 });
    assert.ok(result.skipped >= 1, `skipped=${result.skipped}`);
    assert.equal(result.status, 'budget_exhausted');
    const zero = await collect(urls, { allowPrivateNetwork: true, timeoutMs: 300, crawl4aiUrl: '', maxAttempts: 0, maxChars: 8000 });
    assert.equal(zero.status, 'budget_exhausted');
    assert.equal(zero.skipped, urls.length);
  } finally { await fixture.close(); }
});

test('BUD-04 pre-aborted signal reports cancelled without fetching', async () => {
  const fixture = await budgetFixture();
  try {
    const controller = new AbortController();
    controller.abort();
    const before = fixture.state.hits;
    const result = await collect([`${fixture.url}/doc`], { allowPrivateNetwork: true, timeoutMs: 300, crawl4aiUrl: '', signal: controller.signal, maxChars: 4000 });
    assert.equal(result.status, 'cancelled');
    assert.equal(result.code, 'CANCELLED');
    assert.equal(fixture.state.hits, before);
  } finally { await fixture.close(); }
});

test('BUD-05 redaction covers bearer text, key assignments and encoded params', async () => {
  const fixture = await budgetFixture();
  try {
    const result = await collect([`${fixture.url}/secrets`], { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', maxChars: 8000 });
    assert.equal(result.records.length, 1);
    const joined = `${result.records[0].title} ${result.records[0].text}`;
    for (const secret of ['synthetic-token-123', 'syntheticsecret99', 'syntheticenc99', 'syntheticjson99', 'syntheticsig99', 'AKIASYNTHETIC']) {
      assert.ok(!joined.includes(secret), `leaked ${secret}`);
    }
    assert.ok(joined.includes('<redacted>'));
    assert.ok(joined.includes('password rotation'));
  } finally { await fixture.close(); }
});

test('long access-denied page is a terminal gate, not evidence', async () => {
  const fixture = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Access Denied</title></head><body><p>${'You do not have permission to access this resource on this server. Reference edge errors and request identifiers follow in boilerplate text. '.repeat(6)}</p></body></html>`);
  });
  try {
    await assert.rejects(fetchResearch(`${fixture.url}/denied`, { allowPrivateNetwork: true, crawl4aiUrl: '' }), (error) => {
      assert.equal(error.code, 'GATED_DESTINATION');
      assert.equal(error.attempts[0].code, 'GATED_DESTINATION');
      return true;
    });
  } finally { await close(fixture.server); }
});

test('known binary document URL is not escalated to browser providers after HTTP failure', async () => {
  let crawlHits = 0;
  const crawl = await listen((req, res) => { crawlHits += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ results: [{ url: 'x', markdown: '# Rendered' }] })); });
  try {
    await assert.rejects(fetchResearch('http://127.0.0.1:1/report.pdf', { allowPrivateNetwork: true, crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token', timeoutMs: 300 }), (error) => {
      assert.equal(error.code, 'UNSUPPORTED_FORMAT');
      assert.deepEqual(error.attempts.map((attempt) => attempt.provider), ['http']);
      return true;
    });
    assert.equal(crawlHits, 0);
  } finally { await close(crawl.server); }
});

test('empty collect with zero budget reports no truncation', async () => {
  const result = await collect([], { maxChars: 0 });
  assert.equal(result.truncated, false);
  assert.equal(result.omitted, 0);
  assert.equal(result.status, 'complete');
});

test('assertPublicDestination rejects credential-bearing URLs', async () => {
  const { assertPublicDestination } = await import('../skills/pi-data-search/bin/search.mjs');
  await assert.rejects(assertPublicDestination(new URL('http://alice:synthetic@127.0.0.1:1/x'), { allowPrivateNetwork: true }), (error) => {
    assert.equal(error.code, 'UNSAFE_DESTINATION');
    return true;
  });
});

// --- Wave 3 / PDS-05 discovery adapter + PDS-06 query path ---

async function discoveryFixture(results) {
  const state = { hits: 0 };
  const fixture = await listen((req, res) => {
    state.hits += 1;
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const meta = { ok: true, results, sources: [{ id: 'github', status: 'ok', items: results.length }] };
      const text = `[meta] ${JSON.stringify(meta)}\n1. HANDLE · Some Title : github · 1 indexes`;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } }));
    });
  });
  return { ...fixture, state, close: () => close(fixture.server) };
}

test('discover returns validated candidates and backend provenance', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const fixture = await discoveryFixture([
    { rank: 1, url: 'https://example.test/a', source_type: 'community', handle: 'H1' },
    { rank: 2, url: 'ftp://example.test/b', source_type: 'community', handle: 'H2' },
    { rank: 3, url: 'https://user:synthetic@example.test/c', source_type: 'community', handle: 'H3' },
  ]);
  try {
    const result = await discover('some query', { endpoint: `${fixture.url}/mcp`, policy: { allowHostedKeyless: true } });
    assert.equal(result.status, 'complete');
    assert.deepEqual(result.candidates.map((c) => c.url), ['https://example.test/a']);
    assert.equal(result.dropped, 2);
    assert.deepEqual(result.backends, [{ id: 'github', status: 'ok' }]);
    assert.equal(result.provider, 'donsetch');
  } finally { await fixture.close(); }
});

test('discover rejects empty query and exhausted deadline without fetching', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const fixture = await discoveryFixture([]);
  try {
    const bad = await discover('  ', { endpoint: `${fixture.url}/mcp`, policy: { allowHostedKeyless: true } });
    assert.equal(bad.status, 'failed');
    assert.equal(bad.code, 'BAD_INPUT');
    const exhausted = await discover('query', { endpoint: `${fixture.url}/mcp`, deadlineMs: 0, policy: { allowHostedKeyless: true } });
    assert.equal(exhausted.status, 'budget_exhausted');
    assert.equal(fixture.state.hits, 0);
  } finally { await fixture.close(); }
});

test('provider policy blocks local providers and strict local-only mode', async () => {
  const { discover, providerStatus } = await import('../skills/pi-data-search/bin/discovery.mjs');
  assert.equal(providerStatus({}, {}).available, false);
  assert.equal(providerStatus({ allowHostedKeyless: true }, {}).available, true);
  assert.equal(providerStatus({ allowHostedKeyless: true, allowLocalProviders: false }, {}).available, false);
  assert.equal(providerStatus({ allowHostedKeyless: true, strictLocalOnly: true }, {}).available, false);
  const blocked = await discover('query', { policy: { allowLocalProviders: false } });
  assert.equal(blocked.code, 'NO_SEARCH_PROVIDER');
  assert.equal(blocked.status, 'failed');
});

test('discover normalizes upstream HTTP failures', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const fixture = await listen((req, res) => { res.writeHead(500); res.end('boom'); });
  try {
    const result = await discover('query', { endpoint: `${fixture.url}/mcp`, policy: { allowHostedKeyless: true } });
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'PROVIDER_UNAVAILABLE');
    assert.equal(result.attempts[0].provider, 'donsetch');
  } finally { await close(fixture.server); }
});

test('searchQuery goes from query to evidence through one shared budget', async () => {
  const { searchQuery } = await import('../skills/pi-data-search/bin/search.mjs');
  const articles = await listen((req, res) => {
    if (req.url === '/missing') { res.writeHead(404); res.end('nope'); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Found</title></head><body><p>Documentation prose long enough to be extracted as article evidence for the query pipeline test fixture purpose.</p></body></html>');
  });
  const discovery = await discoveryFixture([
    { rank: 1, url: `${articles.url}/doc`, source_type: 'community', handle: 'H1' },
    { rank: 2, url: `${articles.url}/missing`, source_type: 'community', handle: 'H2' },
  ]);
  try {
    const result = await searchQuery('some query', { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', allowHostedKeyless: true, endpoint: `${discovery.url}/mcp`, maxChars: 12000 });
    assert.equal(result.records.length, 1);
    assert.equal(result.status, 'partial');
    assert.equal(result.discovery.provider, 'donsetch');
    assert.equal(result.discovery.candidates.length, 2);
  } finally { await discovery.close(); await close(articles.server); }
});

test('searchQuery without discovery candidates reports NO_SEARCH_PROVIDER status', async () => {
  const { searchQuery } = await import('../skills/pi-data-search/bin/search.mjs');
  const result = await searchQuery('some query', { endpoint: 'http://127.0.0.1:1/mcp', timeoutMs: 300, maxChars: 4000 });
  assert.equal(result.status, 'failed');
  assert.equal(result.records.length, 0);
  assert.equal(result.discovery.status, 'failed');
});

test('searchQuery redacts candidate URLs and fits discovery inside the byte budget', async () => {
  const { searchQuery } = await import('../skills/pi-data-search/bin/search.mjs');
  const articles = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Found</title></head><body><p>Documentation prose long enough to be extracted as article evidence for the query pipeline test fixture purpose.</p></body></html>');
  });
  const discovery = await discoveryFixture([
    { rank: 1, url: `${articles.url}/doc?token=synthetictok99`, source_type: 'community', handle: 'H1' },
  ]);
  try {
    const result = await searchQuery('some query', { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', allowHostedKeyless: true, endpoint: `${discovery.url}/mcp`, maxChars: 600 });
    const joined = JSON.stringify(result.discovery.candidates);
    assert.ok(!joined.includes('synthetictok99'), `candidate URL leaked token: ${joined}`);
    assert.ok(Buffer.byteLength(JSON.stringify(result, null, 2), 'utf8') <= 600, 'emitted JSON exceeds byte budget');
  } finally { await discovery.close(); await close(articles.server); }
});

test('searchQuery enforces --max-results on retrieved records', async () => {
  const { searchQuery } = await import('../skills/pi-data-search/bin/search.mjs');
  const articles = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html><head><title>Doc ${req.url}</title></head><body><p>Documentation prose long enough to be extracted as article evidence for the query pipeline test fixture purpose.</p></body></html>`);
  });
  const discovery = await discoveryFixture([
    { rank: 1, url: `${articles.url}/one`, source_type: 'community', handle: 'H1' },
    { rank: 2, url: `${articles.url}/two`, source_type: 'community', handle: 'H2' },
  ]);
  try {
    const result = await searchQuery('some query', { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', allowHostedKeyless: true, endpoint: `${discovery.url}/mcp`, maxChars: 12000, maxResults: 1 });
    assert.equal(result.records.length, 1);
  } finally { await discovery.close(); await close(articles.server); }
});

test('discover accepts SSE responses, rejects malformed content, strips fragments', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const policy = { allowHostedKeyless: true };
  const metaText = (results) => `[meta] ${JSON.stringify({ ok: true, results, sources: [] })}\n1. H1 · Frag Doc : example · 1 indexes`;
  const sse = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const payload = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: metaText([{ rank: 1, url: 'https://example.test/a#access_token=syntheticfrag', source_type: 'x', handle: 'H1' }]) }] } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
    });
  });
  try {
    const viaSse = await discover('q', { endpoint: `${sse.url}/mcp`, policy });
    assert.equal(viaSse.status, 'complete');
    assert.equal(viaSse.candidates[0].url, 'https://example.test/a');
    assert.equal(viaSse.candidates[0].title, 'Frag Doc');
  } finally { await close(sse.server); }
  const malformed = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [null, { type: 'text', text: 'plain text without meta' }] } }));
  });
  try {
    const bad = await discover('q', { endpoint: `${malformed.url}/mcp`, policy });
    assert.equal(bad.status, 'failed');
    assert.equal(bad.code, 'BAD_RESPONSE');
  } finally { await close(malformed.server); }
});

test('discover honors caller timeoutMs, caps response size, redacts candidate titles', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const policy = { allowHostedKeyless: true };
  const slow = await listen((req, res) => {
    setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }, 400);
  });
  try {
    const started = Date.now();
    const timedOut = await discover('q', { endpoint: `${slow.url}/mcp`, policy, timeoutMs: 60 });
    assert.equal(timedOut.status, 'failed');
    assert.equal(timedOut.code, 'TIMEOUT');
    assert.ok(Date.now() - started < 300, `elapsed ${Date.now() - started}ms`);
  } finally { await close(slow.server); }
  const big = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'x'.repeat(2_100_000) }] } }));
  });
  try {
    const oversized = await discover('q', { endpoint: `${big.url}/mcp`, policy });
    assert.equal(oversized.status, 'failed');
    assert.equal(oversized.code, 'BAD_RESPONSE');
  } finally { await close(big.server); }
  const titled = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    const meta = { ok: true, results: [{ rank: 1, url: 'https://example.test/a', source_type: 'x', handle: 'H1' }], sources: [] };
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: `[meta] ${JSON.stringify(meta)}\n1. H1 · leaked token=synthetictok99 here : example · 1 indexes` }] } }));
  });
  try {
    const found = await discover('q', { endpoint: `${titled.url}/mcp`, policy });
    assert.equal(found.status, 'complete');
    assert.ok(!found.candidates[0].title.includes('synthetictok99'), `title leaked: ${found.candidates[0].title}`);
  } finally { await close(titled.server); }
});

test('searchQuery accounts candidates omitted by maxCandidates', async () => {
  const { searchQuery } = await import('../skills/pi-data-search/bin/search.mjs');
  const articles = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Found</title></head><body><p>Documentation prose long enough to be extracted as article evidence for the query pipeline test fixture purpose.</p></body></html>');
  });
  const discovery = await discoveryFixture([
    { rank: 1, url: `${articles.url}/one`, source_type: 'community', handle: 'H1' },
    { rank: 2, url: `${articles.url}/two`, source_type: 'community', handle: 'H2' },
  ]);
  try {
    const result = await searchQuery('some query', { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', allowHostedKeyless: true, endpoint: `${discovery.url}/mcp`, maxChars: 12000, maxCandidates: 1 });
    assert.equal(result.discovery.candidates.length, 1);
    assert.equal(result.discovery.omittedCandidates, 1);
  } finally { await discovery.close(); await close(articles.server); }
});

// --- Wave 4 / R07 runtime hardening ---

test('R07-01 createBudget has a bounded default deadline', async () => {
  const { createBudget, DEFAULT_DEADLINE_MS } = await import('../skills/pi-data-search/bin/budget.mjs');
  const budget = createBudget({});
  assert.ok(Number.isFinite(budget.remainingMs()));
  assert.ok(budget.remainingMs() > 0 && budget.remainingMs() <= DEFAULT_DEADLINE_MS);
  assert.ok(DEFAULT_DEADLINE_MS > 0 && DEFAULT_DEADLINE_MS <= 300_000);
});

test('R07-02 maxAttempts=0 prevents discovery network calls; attempts are shared', async () => {
  const { searchQuery } = await import('../skills/pi-data-search/bin/search.mjs');
  const discovery = await discoveryFixture([{ rank: 1, url: 'https://example.test/a', source_type: 'x', handle: 'H1' }]);
  try {
    const zero = await searchQuery('q', { endpoint: `${discovery.url}/mcp`, allowHostedKeyless: true, maxAttempts: 0, maxChars: 4000 });
    assert.equal(zero.status, 'budget_exhausted');
    assert.equal(discovery.state.hits, 0);
  } finally { await discovery.close(); }
});

test('R07-03 final bundle fits byte budget including discovery metadata', async () => {
  const { searchQuery } = await import('../skills/pi-data-search/bin/search.mjs');
  const articles = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Found</title></head><body><p>Documentation prose long enough to be extracted as article evidence for the query pipeline test fixture purpose.</p></body></html>');
  });
  const manyBackends = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const meta = { ok: true, results: [{ rank: 1, url: `${articles.url}/doc`, source_type: 'x', handle: 'H1' }], sources: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, status: 'ok', items: 3 })) };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: `[meta] ${JSON.stringify(meta)}` }] } }));
    });
  });
  try {
    const result = await searchQuery('q', { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', allowHostedKeyless: true, endpoint: `${manyBackends.url}/mcp`, maxChars: 700 });
    const bytes = Buffer.byteLength(JSON.stringify(result, null, 2), 'utf8');
    assert.ok(bytes <= 700, `emitted ${bytes} > 700`);
  } finally { await close(manyBackends.server); await close(articles.server); }
});

test('R07-04 providerStatus distinguishes registration, config, policy and reachability without probing', async () => {
  const { providerStatus } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const blocked = providerStatus({}, {});
  assert.equal(blocked.registered, true);
  assert.equal(blocked.configured, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reachable, 'unknown');
  assert.equal(blocked.functional, 'unknown');
  assert.equal(blocked.state, 'blocked_by_policy');
  const allowed = providerStatus({ allowHostedKeyless: true }, {});
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.state, 'configured');
  assert.equal(allowed.reachable, 'unknown');
});

test('R07-05 registry dispatch is data-driven', async () => {
  const mod = await import('../skills/pi-data-search/bin/discovery.mjs');
  assert.equal(typeof mod.PROVIDER_REGISTRY[0].discover, 'function');
  assert.equal(mod.PROVIDER_REGISTRY[0].discover, mod.discoverDonsetch);
});

test('R07-06 duplicate candidates are deduplicated before retrieval', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const fixture = await discoveryFixture([
    { rank: 1, url: 'https://example.test/a?utm_source=x', source_type: 'x', handle: 'H1' },
    { rank: 2, url: 'https://EXAMPLE.test/a#section', source_type: 'x', handle: 'H2' },
    { rank: 3, url: 'https://example.test/b', source_type: 'x', handle: 'H3' },
  ]);
  try {
    const result = await discover('q', { endpoint: `${fixture.url}/mcp`, policy: { allowHostedKeyless: true } });
    assert.equal(result.status, 'complete');
    assert.equal(result.candidates.length, 2);
    assert.equal(result.duplicates, 1);
    assert.equal(result.candidates[0].rank, 1);
  } finally { await fixture.close(); }
});

test('R07-07 MCP integrity: id mismatch, isError and meta.ok=false fail closed', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const policy = { allowHostedKeyless: true };
  const mk = (payload) => listen((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); });
  const cases = [
    { jsonrpc: '2.0', id: 999, result: { content: [{ type: 'text', text: '[meta] {"ok":true,"results":[],"sources":[]}' }] } },
    { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: '[meta] {"ok":true,"results":[],"sources":[]}' }] } },
    { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '[meta] {"ok":false,"results":[],"sources":[]}' }] } },
    { id: 1, result: { content: [] } },
  ];
  for (const payload of cases) {
    const fixture = await mk(payload);
    try {
      const result = await discover('q', { endpoint: `${fixture.url}/mcp`, policy });
      assert.equal(result.status, 'failed', JSON.stringify(payload).slice(0, 80));
      assert.equal(result.candidates.length, 0);
    } finally { await close(fixture.server); }
  }
});

test('R07-08 direct adapter invocation cannot bypass policy; endpoint credentials rejected', async () => {
  const { discoverDonsetch } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const fixture = await discoveryFixture([{ rank: 1, url: 'https://example.test/a', source_type: 'x', handle: 'H1' }]);
  try {
    const blocked = await discoverDonsetch('q', { endpoint: `${fixture.url}/mcp` });
    assert.equal(blocked.status, 'failed');
    assert.equal(blocked.code, 'BLOCKED_BY_POLICY');
    const badEndpoint = await discoverDonsetch('q', { endpoint: 'http://user:synthetic@127.0.0.1:8765/mcp', policy: { allowHostedKeyless: true } });
    assert.equal(badEndpoint.status, 'failed');
    assert.equal(fixture.state.hits, 0);
  } finally { await fixture.close(); }
});

test('R07-09 CLI search/read subcommands work and stay backward compatible', async () => {
  const discovery = await discoveryFixture([{ rank: 1, url: 'https://example.test/a', source_type: 'x', handle: 'H1' }]);
  const articles = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Found</title></head><body><p>Documentation prose long enough to be extracted as article evidence for the query pipeline test fixture purpose.</p></body></html>');
  });
  try {
    const env = { ...process.env, DONSETCH_ENDPOINT: `${discovery.url}/mcp`, RESEARCH_ALLOW_PRIVATE_NETWORK: '1' };
    const runCli = async (args) => {
      try {
        const { stdout } = await execFileAsync(process.execPath, [cli, ...args], { env, timeout: 15000 });
        return { status: 0, stdout };
      } catch (error) {
        return { status: error.code ?? 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
      }
    };
    const searchRun = await runCli(['search', 'some query', '--json', '--allow-hosted-keyless', '--max-candidates', '1']);
    const parsedSearch = JSON.parse(searchRun.stdout);
    assert.equal(parsedSearch.discovery.provider, 'donsetch');
    assert.equal(parsedSearch.discovery.candidates.length, 1);
    // The CLI has no private-network bypass by design: loopback targets are refused.
    const readRun = await runCli(['read', `${articles.url}/doc`, '--json']);
    assert.equal(readRun.status, 1);
    assert.equal(JSON.parse(readRun.stdout).code, 'UNSAFE_DESTINATION');
    const legacy = await runCli(['--url', `${articles.url}/doc`, '--json']);
    assert.equal(legacy.status, 1);
    assert.equal(JSON.parse(legacy.stdout).code, 'UNSAFE_DESTINATION');
  } finally { await discovery.close(); await close(articles.server); }
});

test('R07 cumulative response-byte budget fails the response that exceeds it', async () => {
  const fixture = await budgetFixture();
  try {
    const result = await collect([`${fixture.url}/doc`], { allowPrivateNetwork: true, timeoutMs: 1000, crawl4aiUrl: '', maxResponseBytes: 10, maxChars: 8000 });
    assert.equal(result.status, 'budget_exhausted');
    assert.equal(result.records.length, 0);
  } finally { await fixture.close(); }
});

test('R07 candidate limit applies after validation and dedup', async () => {
  const { discover } = await import('../skills/pi-data-search/bin/discovery.mjs');
  const fixture = await discoveryFixture([
    { rank: 1, url: 'ftp://example.test/bad', source_type: 'x', handle: 'H1' },
    { rank: 2, url: 'https://example.test/a', source_type: 'x', handle: 'H2' },
    { rank: 3, url: 'https://example.test/b', source_type: 'x', handle: 'H3' },
  ]);
  try {
    const result = await discover('q', { endpoint: `${fixture.url}/mcp`, policy: { allowHostedKeyless: true }, maxCandidates: 2 });
    assert.equal(result.candidates.length, 2);
    assert.equal(result.offered, 3);
    assert.equal(result.dropped, 1);
  } finally { await fixture.close(); }
});
