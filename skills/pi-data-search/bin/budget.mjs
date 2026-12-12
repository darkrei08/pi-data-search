// Shared research budget: serialized output size, the global runtime deadline
// and cumulative attempt/byte accounting shared by discovery and retrieval.
// The CLI emits JSON.stringify(result, null, 2); the budget measures exactly
// that representation in UTF-8 bytes, not UTF-16 characters of a compact form.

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
