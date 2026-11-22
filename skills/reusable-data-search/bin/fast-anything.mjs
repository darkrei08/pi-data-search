#!/usr/bin/env node
// Read-only bridge to fast-anything: only the allowlisted local subcommands run, always with an argv array and without a shell.
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ALLOWLIST = new Set(['doctor', 'scan', 'list-candidates']);
const DEFAULT_MAX_CHARS = 12_000;
const DEFAULT_MAX_RESULTS = 20;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_STATE_BYTES = 2_000_000;
const MAX_FIELD_CHARS = 200;
const CLI = 'skills/reusable-data-search/bin/fast-anything.mjs';

class UsageError extends Error {}

function validateName(name) {
  if (typeof name !== 'string' || !ALLOWLIST.has(name)) throw new UsageError(`not allowlisted: ${String(name)} (allowed: ${[...ALLOWLIST].join(', ')})`);
  return name;
}

function budgeted(value, budget) {
  const text = String(value ?? '');
  const take = Math.max(0, Math.min(MAX_FIELD_CHARS, budget) - 1);
  if (text.length <= take + 1) return { text, used: text.length, truncated: false };
  return { text: `${text.slice(0, take)}…`, used: take + 1, truncated: true };
}

function clipList(values, budget) {
  const texts = [];
  let remaining = budget;
  let truncated = false;
  for (const value of values || []) {
    if (remaining <= 0) { truncated = true; break; }
    const clipped = budgeted(value, remaining);
    texts.push(clipped.text);
    remaining -= clipped.used;
    truncated ||= clipped.truncated;
  }
  return { texts, remaining, truncated };
}

export function listCandidates({ dir = '.', maxResults = DEFAULT_MAX_RESULTS, maxChars = DEFAULT_MAX_CHARS } = {}) {
  const base = resolve(dir);
  const statePath = join(base, '.fast', 'state.json');
  const report = { command: 'list-candidates', dir: base, scanCommand: [], candidates: [], total: 0, truncated: false, omitted: 0, expected: statePath };
  let raw;
  try {
    if (statSync(statePath).size > MAX_STATE_BYTES) return { ...report, error: 'scan_state_too_large' };
    raw = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { ...report, error: 'scan_state_missing' };
    return { ...report, error: 'scan_state_invalid', message: error.message };
  }
  const hotspots = Array.isArray(raw?.hotspots) ? raw.hotspots : [];
  const ranked = [...hotspots].sort((a, b) => (Number(b?.score) || 0) - (Number(a?.score) || 0) || String(a?.id).localeCompare(String(b?.id)));
  const limit = Math.max(0, Number(maxResults) || 0);
  let budget = Math.max(0, Number(maxChars) || 0);
  let truncated = false;
  for (const hotspot of ranked.slice(0, limit)) {
    if (budget <= 0) { truncated = true; break; }
    const fields = {};
    for (const key of ['id', 'name', 'file']) {
      const clipped = budgeted(hotspot?.[key], budget);
      fields[key] = clipped.text;
      budget -= clipped.used;
      truncated ||= clipped.truncated;
    }
    const blockers = clipList(hotspot?.blockers, budget);
    budget = blockers.remaining;
    const warnings = clipList(hotspot?.warnings, budget);
    budget = warnings.remaining;
    truncated ||= blockers.truncated || warnings.truncated;
    report.candidates.push({
      ...fields,
      line: hotspot?.line ?? null,
      ncalls: hotspot?.ncalls ?? null,
      share: hotspot?.share ?? null,
      portability: hotspot?.portability ?? null,
      score: hotspot?.score ?? null,
      blockers: blockers.texts,
      warnings: warnings.texts,
    });
  }
  return {
    ...report,
    scanCommand: Array.isArray(raw?.command) ? raw.command.map(String) : [],
    total: hotspots.length,
    omitted: Math.max(0, hotspots.length - report.candidates.length),
    truncated,
  };
}

export async function runAllowlisted({ name, dir = '.', command = [], maxResults = DEFAULT_MAX_RESULTS, maxChars = DEFAULT_MAX_CHARS, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  validateName(name);
  if (name === 'list-candidates') return listCandidates({ dir, maxResults, maxChars });
  const base = resolve(dir);
  const argv = name === 'scan' ? ['scan', '-C', base, '--', ...command] : ['doctor', '-C', base];
  if (name === 'scan') {
    if (!Array.isArray(command) || command.length === 0) throw new UsageError('scan requires -- <command...>');
    if (command.some((word) => typeof word !== 'string' || !word)) throw new UsageError('scan command words must be non-empty strings');
  }
  const bin = process.env.FAST_ANYTHING_BIN || 'fast-anything';
  const report = { command: name, argv, shell: false, exitCode: null, signal: null, timedOut: false, truncated: false, omitted: 0, output: '' };
  const cap = Math.max(0, Number(maxChars) || 0);
  let kept = '';
  let total = 0;
  await new Promise((done) => {
    const child = spawn(bin, argv, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], timeout: Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS) });
    //NOTE: utf8 decoding on the stream keeps multi-byte characters intact across chunk boundaries
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const collect = (text) => {
      total += text.length;
      if (kept.length < cap) kept += text.slice(0, cap - kept.length);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => { report.error = error.code || 'spawn_failed'; report.message = error.message; done(); });
    child.on('close', (code, signal) => {
      report.exitCode = code;
      report.signal = signal;
      report.timedOut = code === null && Boolean(signal);
      done();
    });
  });
  report.omitted = Math.max(0, total - kept.length);
  report.truncated = report.omitted > 0;
  report.output = report.truncated ? `${kept.slice(0, Math.max(0, cap - 1))}…` : kept;
  return report;
}

const USAGE = `Usage: node ${CLI} <doctor|scan|list-candidates> [--dir <path>] [--max-results N] [--max-chars N] [--timeout-ms N] [-- <command...>]`;

function parseArgs(argv) {
  let name;
  let dir;
  let maxResults;
  let maxChars;
  let timeoutMs;
  let command = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { command = argv.slice(i + 1); break; }
    if (arg === '--dir') dir = argv[++i];
    else if (arg === '--max-results') maxResults = Number(argv[++i]);
    else if (arg === '--max-chars') maxChars = Number(argv[++i]);
    else if (arg === '--timeout-ms') timeoutMs = Number(argv[++i]);
    else if (arg === '--help') throw Object.assign(new UsageError(USAGE), { help: true });
    else if (arg.startsWith('-')) throw new UsageError(`unknown option: ${arg}`);
    else if (name) throw new UsageError(`unexpected argument: ${arg}`);
    else name = arg;
  }
  if (!name) throw new UsageError(USAGE);
  validateName(name);
  return { name, dir, maxResults, maxChars, timeoutMs, command };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    const report = await runAllowlisted(parsed);
    console.log(JSON.stringify(report, null, 2));
    if (report.error) process.exitCode = 1;
    else if (report.exitCode) process.exitCode = report.exitCode;
  } catch (error) {
    console.error(JSON.stringify({ error: error.help ? 'help' : 'invalid_request', message: error.message }));
    process.exitCode = error.help ? 0 : 1;
  }
}
