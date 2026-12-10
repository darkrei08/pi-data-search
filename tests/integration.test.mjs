import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { collect, fetchResearch } from '../skills/pi-data-search/bin/search.mjs';

const execFileAsync = promisify(execFile);
const cli = new URL('../skills/pi-data-search/bin/search.mjs', import.meta.url);
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

async function listen(handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test('the helper ships with no runtime dependencies', () => {
  assert.deepEqual(Object.keys(packageJson.dependencies || {}), []);
  assert.deepEqual(Object.keys(packageJson.devDependencies || {}), []);
});

test('CLI help and argument errors are stable', async () => {
  const help = await execFileAsync(process.execPath, [cli.pathname, '--help']);
  assert.match(help.stdout, /Usage:/);
  for (const args of [[], ['--url', 'http://127.0.0.1:1/x', '--bogus']]) {
    await assert.rejects(execFileAsync(process.execPath, [cli.pathname, ...args]), (error) => {
      assert.equal(error.code, 1, args.join(' '));
      assert.match(error.stderr, /invalid_request/);
      return true;
    });
  }
});

test('a three-provider chain keeps every attempt in order', async () => {
  const target = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const crawl = await listen((req, res) => { res.writeHead(503); res.end('unavailable'); });
  const browser = await listen((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ url: `${target.url}/page`, text: '# Browser answer' }));
  });
  try {
    const { record, attempts } = await fetchResearch(`${target.url}/page`, {
      allowPrivateNetwork: true,
      crawl4aiUrl: `${crawl.url}/crawl`, crawl4aiToken: 'test-token',
      playwrightUrl: `${browser.url}/scrape`, enablePlaywright: true,
    });
    assert.equal(record.provider, 'playwright');
    assert.match(record.text, /Browser answer/);
    assert.deepEqual(attempts.map((attempt) => [attempt.provider, attempt.code]), [['http', 'HTTP_ERROR'], ['crawl4ai', 'HTTP_ERROR']]);
  } finally {
    await close(target.server);
    await close(crawl.server);
    await close(browser.server);
  }
});

test('collect is deterministic apart from retrieval timestamps', async () => {
  const target = await listen((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>Stable</title><p>same</p>'); });
  try {
    const strip = (result) => ({
      records: result.records.map(({ retrievedAt, retrieval, freshness, citation, ...rest }) => rest),
      failures: result.failures,
      truncated: result.truncated,
      omitted: result.omitted,
    });
    const first = strip(await collect([`${target.url}/a`, `${target.url}/b`], { allowPrivateNetwork: true, crawl4aiUrl: '' }));
    const second = strip(await collect([`${target.url}/a`, `${target.url}/b`], { allowPrivateNetwork: true, crawl4aiUrl: '' }));
    assert.deepEqual(first, second);
  } finally {
    await close(target.server);
  }
});

test('multi-URL collect separates records from failures', async () => {
  const good = await listen((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>good</p>'); });
  const bad = await listen((req, res) => { res.writeHead(500); res.end('boom'); });
  try {
    const result = await collect([`${good.url}/ok`, `${bad.url}/fail`], { allowPrivateNetwork: true, crawl4aiUrl: '' });
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].url, `${good.url}/ok`);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].code, 'PROVIDER_UNAVAILABLE');
    assert.equal(result.failures[0].url, bad.url);
  } finally {
    await close(good.server);
    await close(bad.server);
  }
});
