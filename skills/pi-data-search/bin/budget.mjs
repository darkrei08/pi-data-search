// Shared research budget: serialized output size and the global runtime deadline.
// The CLI emits JSON.stringify(result, null, 2); the budget measures exactly that
// representation in UTF-8 bytes, not UTF-16 characters of a compact serialization.

export function serializedBytes(value) {
  return Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8');
}

export function createBudget(options = {}) {
  const startedAt = performance.now();
  const deadlineMs = Number(options.deadlineMs);
  const deadlineAt = Number.isFinite(options.deadlineAt) ? options.deadlineAt : Number.isFinite(deadlineMs) ? startedAt + Math.max(0, deadlineMs) : null;
  const signal = options.signal instanceof AbortSignal ? options.signal : null;
  return {
    startedAt,
    deadlineAt,
    signal,
    remainingMs() {
      if (signal?.aborted) return 0;
      if (deadlineAt === null) return Infinity;
      return deadlineAt - performance.now();
    },
    exhausted() {
      return this.remainingMs() <= 0;
    },
    cancelled() {
      return Boolean(signal?.aborted);
    },
  };
}
