import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GATED_STATUSES, STOP_CODES } from '../skills/pi-data-search/bin/search.mjs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const contract = read('../docs/routing-contract.md');
const helper = read('../skills/pi-data-search/bin/search.mjs');
const skill = read('../skills/pi-data-search/SKILL.md');
const providers = read('../skills/pi-data-search/references/providers.md');

test('routing contract is versioned and names both owners', () => {
  assert.match(contract, /Contract version: 1\.1\.0/);
  assert.match(contract, /pi-data-search \(skill\)/);
  assert.match(contract, /data-research-stack/);
});

test('helper provider order matches the contract route', () => {
  const order = "[['http', fetchHttp], ['crawl4ai', fetchCrawl4ai], ['playwright', fetchPlaywright]]";
  assert.ok(helper.includes(order), 'provider order in search.mjs drifted from the contract');
  assert.match(contract, /HTTP\s*\n2\. Configured Crawl4AI|1\. HTTP/);
  assert.match(contract, /Playwright \(opt-in\) - DEPRECATED/);
  assert.match(providers, /HTTP -> configured Crawl4AI -> opt-in Playwright/);
});

test('stop codes stay aligned between contract and code', () => {
  assert.deepEqual([...GATED_STATUSES].sort((a, b) => a - b), [401, 403, 407, 429]);
  assert.deepEqual([...STOP_CODES].sort(), ['CHALLENGE_PAGE', 'GATED_DESTINATION', 'UNSAFE_DESTINATION', 'UNSUPPORTED_FORMAT']);
  assert.match(contract, /401.*403.*407.*429/s);
  assert.match(contract, /login wall or challenge page/);
});

test('evidence schema fields stay documented together', () => {
  for (const field of ['records[]', 'failures[]', 'truncated', 'omitted', 'omittedRecords', 'omittedFailures', 'skipped', 'status', 'freshness', 'retrieval', 'citation', 'attempts[]']) {
    assert.ok(contract.includes(field), `${field} missing from contract schema`);
  }
  for (const field of ['records', 'failures', 'truncated', 'omitted', 'omittedRecords', 'omittedFailures', 'skipped', 'status', 'code', 'citation', 'freshness']) {
    assert.ok(skill.includes(field), `${field} missing from skill output contract`);
  }
});

test('retired routes are marked, not silently present', () => {
  assert.match(contract, /Lightpanda is retired/);
  assert.match(contract, /Playwright scrape service was retired/);
  assert.match(skill, /HTTP -> configured Crawl4AI -> opt-in Playwright/);
});
