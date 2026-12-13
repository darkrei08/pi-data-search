// Shared research budget: serialized output size, the global runtime deadline
// and cumulative attempt/byte accounting shared by discovery and retrieval.
// The CLI emits JSON.stringify(result, null, 2); the budget measures exactly
// that representation in UTF-8 bytes, not UTF-16 characters of a compact form.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_DEADLINE_MS = 120_000;

export function serializedBytes(value) {
  return Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8');
}

export function createBudget(options = {}) {
  const startedAt = performance.now();
  const deadlineMs = Number(options.deadlineMs);
  const deadlineAt = Number.isFinite(options.deadlineAt)
    ? options.deadlineAt
    : startedAt + Math.max(0, Number.isFinite(deadlineMs) ? deadlineMs : DEFAULT_DEADLINE_MS);
  const signal = options.signal instanceof AbortSignal ? options.signal : null;
  const maxAttempts = Number.isSafeInteger(options.maxAttempts) && options.maxAttempts >= 0 ? options.maxAttempts : Infinity;
  const maxResponseBytes = Number.isFinite(options.maxResponseBytes) && options.maxResponseBytes > 0 ? options.maxResponseBytes : Infinity;
  const budget = {
    startedAt,
    deadlineAt,
    signal,
    maxAttempts,
    maxResponseBytes,
    // Logical provider attempts (discovery calls + started provider attempts)
    // and cumulative response bytes, shared across the whole operation.
    attemptsUsed: 0,
    responseBytes: 0,
    remainingMs() {
      if (signal?.aborted) return 0;
      return deadlineAt - performance.now();
    },
    exhausted() {
      return this.cancelled() || this.remainingMs() <= 0 || this.attemptsUsed >= this.maxAttempts || this.responseBytes >= this.maxResponseBytes;
    },
    cancelled() {
      return Boolean(signal?.aborted);
    },
    recordAttempts(count = 1) {
      this.attemptsUsed += count;
    },
    recordResponseBytes(count) {
      this.responseBytes += count;
    },
  };
  return budget;
}

// Operator policy channel shared by every transport (CLI, Pi extension,
// workflow children). Sources, highest authority first: explicit CLI flag /
// env RESEARCH_ALLOW_HOSTED_KEYLESS, then the operator settings file
// extensionSettings["pi-data-search"] under the agent directory. Semantics
// are deny-wins: an explicit false in either layer (settings false, env
// "0"/"false") vetoes enables from the other layer, so an intended operator
// denial cannot be silently overridden. Anything else (unset, malformed
// file, non-boolean values) fails closed. Tool arguments never reach here.
export function readOperatorSettings() {
  try {
    const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
    const parsed = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8'));
    const namespace = parsed?.extensionSettings?.['pi-data-search'];
    return namespace && typeof namespace === 'object' ? namespace : {};
  } catch {
    return {};
  }
}

export function resolveAllowHostedKeyless(explicitEnable = false) {
  const env = process.env.RESEARCH_ALLOW_HOSTED_KEYLESS;
  const fromSettings = readOperatorSettings().allowHostedKeyless;
  if (env === '0' || env === 'false' || fromSettings === false) return false;
  return explicitEnable === true || env === '1' || fromSettings === true;
}
