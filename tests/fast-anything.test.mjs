import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listCandidates, runAllowlisted } from '../skills/reusable-data-search/bin/fast-anything.mjs';

const execFileAsync = promisify(execFile);
const cli = new URL('../skills/reusable-data-search/bin/fast-anything.mjs', import.meta.url).pathname;

function fakeBinary(t, { exitCode = 0, output = 'ok', marker = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fa-fake-'));
  const bin = join(dir, 'fast-anything');
  writeFileSync(bin, `#!/usr/bin/env node
${marker ? "require('node:fs').writeFileSync(process.env.FAKE_MARKER, 'invoked');" : ''}
process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), output: ${JSON.stringify(output)} }));
process.exit(${exitCode});
`);
  chmodSync(bin, 0o755);
  return bin;
}

function writeScanState(dir, hotspots) {
  mkdirSync(join(dir, '.fast'), { recursive: true });
  writeFileSync(join(dir, '.fast', 'state.json'), JSON.stringify({
    version: 1,
    command: ['python3', 'app.py'],
    lang: 'python',
    wall: 0.04,
    hotspots,
    ports: {},
    bench: null,
  }));
}

const hotspot = (id, score, extra = {}) => ({
  id,
  file: 'app.py',
  line: 1,
  end_line: 2,
  name: id.split(':')[1],
  ncalls: 1,
  share: 0.5,
  portability: 0.9,
  score,
  blockers: [],
  warnings: [],
  ...extra,
});

test('runAllowlisted spawns the array argv without a shell and keeps spaced words intact', async (t) => {
  const bin = fakeBinary(t);
  const dir = mkdtempSync(join(tmpdir(), 'fa-proj-'));
  const previous = process.env.FAST_ANYTHING_BIN;
  process.env.FAST_ANYTHING_BIN = bin;
  t.after(() => (previous === undefined ? delete process.env.FAST_ANYTHING_BIN : (process.env.FAST_ANYTHING_BIN = previous)));

  const doctor = await runAllowlisted({ name: 'doctor', dir });
  assert.deepEqual(JSON.parse(doctor.output).argv, ['doctor', '-C', dir]);
  assert.equal(doctor.exitCode, 0);
  assert.equal(doctor.shell, false);

  const scan = await runAllowlisted({ name: 'scan', dir, command: ['python3', '/tmp/my app.py'] });
  assert.deepEqual(JSON.parse(scan.output).argv, ['scan', '-C', dir, '--', 'python3', '/tmp/my app.py']);
});

test('runAllowlisted rejects commands outside the allowlist before spawning', async (t) => {
  const marker = join(mkdtempSync(join(tmpdir(), 'fa-marker-')), 'invoked');
  const bin = fakeBinary(t, { marker });
  const previous = process.env.FAST_ANYTHING_BIN;
  process.env.FAST_ANYTHING_BIN = bin;
  process.env.FAKE_MARKER = marker;
  t.after(() => {
    if (previous === undefined) delete process.env.FAST_ANYTHING_BIN;
    else process.env.FAST_ANYTHING_BIN = previous;
    delete process.env.FAKE_MARKER;
  });

  for (const name of ['port', 'verify', 'enable', 'disable', 'bench', 'go', 'mcp', '']) {
    await assert.rejects(runAllowlisted({ name, dir: process.cwd() }), /not allowlisted/);
  }
  assert.equal(existsSync(marker), false);
});

test('runAllowlisted propagates the child exit code and bounds captured output', async (t) => {
  const bin = fakeBinary(t, { exitCode: 7, output: 'x'.repeat(500) });
  const previous = process.env.FAST_ANYTHING_BIN;
  process.env.FAST_ANYTHING_BIN = bin;
  t.after(() => (previous === undefined ? delete process.env.FAST_ANYTHING_BIN : (process.env.FAST_ANYTHING_BIN = previous)));

  const report = await runAllowlisted({ name: 'doctor', dir: process.cwd(), maxChars: 100 });
  assert.equal(report.exitCode, 7);
  assert.equal(report.truncated, true);
  assert.ok(report.omitted > 0);
  assert.ok(report.output.length <= 100);
});

test('listCandidates ranks recorded hotspots and bounds results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fa-state-'));
  writeScanState(dir, [hotspot('app.py:low', 0.1), hotspot('app.py:high', 0.9, { warnings: ['w'.repeat(400)] }), hotspot('app.py:mid', 0.5)]);

  const bounded = listCandidates({ dir, maxResults: 2, maxChars: 260 });
  assert.deepEqual(bounded.candidates.map((candidate) => candidate.id), ['app.py:high', 'app.py:mid']);
  assert.equal(bounded.total, 3);
  assert.equal(bounded.omitted, 1);
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.candidates[0].warnings[0].length <= 260);
  assert.match(bounded.candidates[0].warnings[0], /…$/);
  assert.deepEqual(bounded.scanCommand, ['python3', 'app.py']);
});

test('listCandidates reports a missing scan state instead of guessing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fa-empty-'));
  const result = listCandidates({ dir });
  assert.equal(result.error, 'scan_state_missing');
  assert.equal(result.expected, join(dir, '.fast', 'state.json'));
  assert.deepEqual(result.candidates, []);
});

test('CLI exits non-zero on an unknown subcommand and on scan without --', async () => {
  await assert.rejects(execFileAsync(process.execPath, [cli, 'port'], { env: { ...process.env, FAST_ANYTHING_BIN: '/nonexistent' } }), (error) => error.code === 1 && /not allowlisted/.test(error.stderr));
  await assert.rejects(execFileAsync(process.execPath, [cli, 'scan', '--dir', tmpdir()], { env: { ...process.env, FAST_ANYTHING_BIN: '/nonexistent' } }), (error) => error.code === 1 && /requires --/.test(error.stderr));
});

test('CLI plumbs --max-results and --max-chars to list-candidates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fa-cli-'));
  writeScanState(dir, [hotspot('app.py:a', 0.9), hotspot('app.py:b', 0.5)]);
  const { stdout } = await execFileAsync(process.execPath, [cli, 'list-candidates', '--dir', dir, '--max-results', '1', '--max-chars', '500']);
  const report = JSON.parse(stdout);
  assert.equal(report.candidates.length, 1);
  assert.equal(report.omitted, 1);
  assert.equal(report.dir, dir);
});

test('runAllowlisted does not report truncation for multi-byte output under the cap', async (t) => {
  const bin = fakeBinary(t, { output: '⚡'.repeat(1000) });
  const previous = process.env.FAST_ANYTHING_BIN;
  process.env.FAST_ANYTHING_BIN = bin;
  t.after(() => (previous === undefined ? delete process.env.FAST_ANYTHING_BIN : (process.env.FAST_ANYTHING_BIN = previous)));

  const report = await runAllowlisted({ name: 'doctor', dir: process.cwd(), maxChars: 12_000 });
  assert.equal(report.truncated, false);
  assert.equal(report.omitted, 0);
  assert.equal(JSON.parse(report.output).output, '⚡'.repeat(1000));
});
