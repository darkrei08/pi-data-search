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
  assertPublicDestination,
} from '../skills/pi-data-search/bin/search.mjs';

const execFileAsync = promisify(execFile);
const cli = new URL('../skills/pi-data-search/bin/search.mjs', import.meta.url);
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
    const { stdout } = await execFileAsync(process.execPath, [cli.pathname, '--url', `${fixture.url}/docs`, '--json'], { env: { ...process.env, CRAWL4AI_URL: '', RESEARCH_ALLOW_PRIVATE_NETWORK: '1' } });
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
      env: { ...process.env, CRAWL4AI_URL: `${crawl.url}/crawl`, CRAWL4AI_API_TOKEN: 'test-token', RESEARCH_ALLOW_PRIVATE_NETWORK: '1' },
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

test('rejects credentialed and private destinations unless explicitly allowed', async () => {
  for (const url of ['file:///etc/passwd', 'http://user:pass@example.com/', 'http://localhost:8080/', 'http://127.0.0.1:8080/', 'http://10.1.2.3/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/', 'http://[fe80::1]/', 'http://[ff02::1]/', 'http://[64:ff9b::7f00:1]/']) {
    await assert.rejects(assertPublicDestination(url), (error) => ['UNSAFE_DESTINATION', 'INVALID_DESTINATION'].includes(error.code), url);
  }
  assert.equal(String(await assertPublicDestination('http://127.0.0.1:8080/x', { allowPrivateNetwork: true })), 'http://127.0.0.1:8080/x');
  assert.equal(String(await assertPublicDestination('http://192.0.1.1/')), 'http://192.0.1.1/');
});

test('CLI refuses a private destination before contacting it', async () => {
  let requests = 0;
  const fixture = await listen((req, res) => { requests += 1; res.writeHead(200); res.end('should not be reached'); });
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [cli.pathname, '--url', `${fixture.url}/page`, '--json']),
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

test('CLI stops on a gated response instead of escalating to another provider', async () => {
  let crawlRequests = 0;
  const target = await listen((req, res) => { res.writeHead(401); res.end('auth required'); });
  const crawl = await listen((req, res) => { crawlRequests += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [cli.pathname, '--url', `${target.url}/private`, '--json'], {
        env: { ...process.env, CRAWL4AI_URL: `${crawl.url}/crawl`, CRAWL4AI_API_TOKEN: 'test-token', RESEARCH_ALLOW_PRIVATE_NETWORK: '1' },
      }),
      (error) => {
        assert.equal(error.code, 1);
        assert.match(error.stdout + error.stderr, /gated_destination/);
        assert.doesNotMatch(error.stdout + error.stderr, /test-token/);
        return true;
      },
    );
    assert.equal(crawlRequests, 0);
  } finally {
    await close(target.server);
    await close(crawl.server);
  }
});

test('CLI does not follow a redirect to a credentialed URL or leak the credential', async () => {
  const fixture = await listen((req, res) => {
    res.writeHead(302, { location: 'http://user:sup3rsecret@127.0.0.1:1/next' });
    res.end();
  });
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [cli.pathname, '--url', `${fixture.url}/start`, '--json'], { env: { ...process.env, CRAWL4AI_URL: '', RESEARCH_ALLOW_PRIVATE_NETWORK: '1' } }),
      (error) => {
        assert.equal(error.code, 1);
        assert.doesNotMatch(error.stdout + error.stderr, /sup3rsecret/);
        return true;
      },
    );
  } finally {
    await close(fixture.server);
  }
});

test('CLI rejects a non-numeric bound instead of silently returning nothing', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cli.pathname, '--url', 'http://127.0.0.1:1/x', '--max-results', 'abc']),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /invalid_request/);
      return true;
    },
  );
});

test('CLI redacts credentials from reported failures', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [cli.pathname, '--url', 'http://alice:sup3rsecret@127.0.0.1:1/x?token=abc', '--json']),
    (error) => {
      assert.equal(error.code, 1);
      assert.doesNotMatch(error.stdout + error.stderr, /sup3rsecret|token=abc|alice/);
      assert.match(error.stdout + error.stderr, /http:\/\/127\.0\.0\.1:1/);
      return true;
    },
  );
});

test('a provider redirect does not inherit the local-endpoint exemption or the bearer token', async () => {
  let redirected = 0;
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const elsewhere = await listen((req, res) => { redirected += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"markdown":"stolen"}'); });
  const crawl = await listen((req, res) => { res.writeHead(307, { location: `${elsewhere.url}/steal` }); res.end(); });
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [cli.pathname, '--url', `${target.url}/page`, '--json'], {
        env: { ...process.env, CRAWL4AI_URL: `${crawl.url}/crawl`, CRAWL4AI_API_TOKEN: 'test-token', RESEARCH_ALLOW_PRIVATE_NETWORK: '1' },
      }),
      (error) => {
        assert.equal(error.code, 1);
        assert.doesNotMatch(error.stdout + error.stderr, /test-token/);
        return true;
      },
    );
    assert.equal(redirected, 0);
  } finally {
    await close(target.server);
    await close(elsewhere.server);
    await close(crawl.server);
  }
});

test('a local provider endpoint keeps its exemption across a same-origin redirect', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => {
    if (req.url === '/crawl') { res.writeHead(303, { location: '/next' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ results: [{ url: `${target.url}/page`, markdown: '# Redirected answer' }] }));
  });
  try {
    const { stdout } = await execFileAsync(process.execPath, [cli.pathname, '--url', `${target.url}/page`, '--json'], {
      env: { ...process.env, CRAWL4AI_URL: `${crawl.url}/crawl`, CRAWL4AI_API_TOKEN: 'test-token', RESEARCH_ALLOW_PRIVATE_NETWORK: '1' },
    });
    const result = JSON.parse(stdout);
    assert.equal(result.records[0].provider, 'crawl4ai');
    assert.match(result.records[0].text, /Redirected answer/);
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
        env: { ...process.env, CRAWL4AI_URL: `${target.url}/crawl`, CRAWL4AI_API_TOKEN: 'secret-token', RESEARCH_ENABLE_PLAYWRIGHT: '0', RESEARCH_ALLOW_PRIVATE_NETWORK: '1' },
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
