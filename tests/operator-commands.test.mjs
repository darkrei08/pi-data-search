import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'pi-data-search', 'bin', 'search.mjs');
const env = { ...process.env, DONSETCH_ENDPOINT: 'http://127.0.0.1:9/mcp' };
delete env.RESEARCH_ALLOW_HOSTED_KEYLESS; // deterministic default policy
env.PI_CODING_AGENT_DIR = mkdtempSync(path.join(tmpdir(), 'pds-operator-agentdir-')); // no real operator settings leak

test('status is passive and machine-readable', async () => {
  const { stdout } = await run(process.execPath, [bin, 'status', '--json'], { env });
  const report = JSON.parse(stdout);
  assert.equal(report.status, 'discovery_unconfigured');
  assert.equal(report.providers[0].provider, 'donsetch');
  assert.equal(report.providers[0].state, 'blocked_by_policy');
  assert.equal(report.providers[0].reachable, 'unknown');
  assert.equal(report.providers[0].functional, 'unknown');
});

test('providers lists registry detail without network probes', async () => {
  const { stdout } = await run(process.execPath, [bin, 'providers', '--json'], { env });
  const report = JSON.parse(stdout);
  assert.equal(report.providers[0].id, 'donsetch');
  assert.equal(report.providers[0].hosting, 'local-service');
  assert.match(report.providers[0].reason, /allowHostedKeyless/);
});

test('doctor does not probe policy-blocked providers', async () => {
  const { stdout } = await run(process.execPath, [bin, 'doctor', '--json'], { env });
  const report = JSON.parse(stdout);
  assert.equal(report.providers[0].probed, false);
  assert.equal(report.providers[0].reachable, 'unknown');
});

test('benchmark evaluates an unavailable-provider row as correct failure', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pds-corpus-'));
  const corpus = path.join(dir, 'corpus.md');
  writeFileSync(corpus, '# Corpus\n\n| # | Kind | Query / target | Expected |\n| --- | --- | --- | --- |\n| 9 | Unavailable provider | `anything` | failed |\n');
  const { stdout } = await run(process.execPath, [bin, 'benchmark', '--corpus', corpus, '--json'], { env });
  const report = JSON.parse(stdout);
  assert.equal(report.total, 1);
  assert.equal(report.passed, 1);
  assert.equal(report.results[0].status, 'failed');
});
