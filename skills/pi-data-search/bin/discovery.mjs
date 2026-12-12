// Discovery layer (PDS-05): candidate URLs are not evidence. They are validated
// here and then handed to the retrieval budget in search.mjs.
//
// DonSeTch runs as a local MCP service (companion stack, loopback only) but its
// answering backends are remote keyless indexes (github, stackexchange, ...):
// "self-hosted" and "keyless" do not mean "local-only". The policy below keeps
// those dimensions explicit instead of conflating them.
import { createBudget } from './budget.mjs';
import { redactText } from './security.mjs';

const MAX_DISCOVERY_BYTES = 2_000_000;

async function readCappedText(response, onBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    const bytes = Buffer.byteLength(text, 'utf8');
    if (onBytes?.(bytes) === false) throw errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted');
    if (bytes > MAX_DISCOVERY_BYTES) throw errorWithCode('BAD_RESPONSE', 'discovery provider response exceeds the size limit');
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    chunks.push(value);
    if (total > MAX_DISCOVERY_BYTES) { onBytes?.(total); await reader.cancel().catch(() => {}); throw errorWithCode('BAD_RESPONSE', 'discovery provider response exceeds the size limit'); }
  }
  if (onBytes?.(total) === false) throw errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted');
  return Buffer.concat(chunks).toString('utf8');
}

export const DEFAULT_POLICY = {
  allowPaidProviders: false,
  allowHostedKeyless: false,
  allowLocalProviders: true,
  allowAuthenticatedBrowser: false,
  strictLocalOnly: false,
};

export function createPolicy(overrides = {}) {
  return { ...DEFAULT_POLICY, ...overrides };
}

function donsetchEndpoint(config = {}) {
  if (config.endpoint) return config.endpoint;
  const env = config.env ?? process.env;
  return env.DONSETCH_ENDPOINT || `http://127.0.0.1:${env.DONSETCH_PORT || 8765}/mcp`;
}

export const PROVIDER_REGISTRY = [
  {
    id: 'donsetch',
    hosting: 'local-service',
    paid: false,
    hostedKeylessBackends: true,
    endpointOf: donsetchEndpoint,
    discover: discoverDonsetch,
  },
];

function endpointConfigured(provider, config) {
  try {
    const endpoint = provider.endpointOf(config);
    if (typeof endpoint !== 'string' || !endpoint.trim()) return false;
    const url = new URL(endpoint);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Passive status only: registration, configuration and policy. Reachability
// and functionality stay 'unknown' until an active, bounded probe runs;
// this function never touches the network or spends provider credit.
export function providerStatus(policyOverrides = {}, config = {}, provider = PROVIDER_REGISTRY[0]) {
  const policy = createPolicy(policyOverrides);
  const configured = endpointConfigured(provider, config);
  let blockReason = null;
  if (provider.paid && !policy.allowPaidProviders) blockReason = 'paid providers are disabled by policy';
  else if (provider.hostedKeylessBackends && !policy.allowHostedKeyless) blockReason = 'providers with remote keyless backends require allowHostedKeyless';
  else if (provider.hosting === 'local-service' && !policy.allowLocalProviders) blockReason = 'local providers are disabled by policy';
  else if (policy.strictLocalOnly && provider.hostedKeylessBackends) blockReason = 'strict local-only policy blocks providers with remote keyless backends';
  const allowed = blockReason === null;
  const state = !allowed ? 'blocked_by_policy' : !configured ? 'registered' : 'configured';
  return {
    provider: provider.id,
    registered: true,
    configured,
    allowed,
    reachable: 'unknown',
    functional: 'unknown',
    state,
    available: allowed && configured,
    code: allowed ? null : 'BLOCKED_BY_POLICY',
    reason: blockReason,
  };
}

function errorWithCode(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'ref', 'referrer']);

function candidateKey(value) {
  const url = new URL(value);
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  url.hash = '';
  return url.toString();
}

function validCandidateUrl(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return null;
    if (url.username || url.password) return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function parseMeta(text) {
  const match = /^\s*\[meta\]\s*(\{[\s\S]*?\})\s*$/m.exec(text ?? '');
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

async function callDonsetchSearch(query, { endpoint, timeoutMs, signal, fetchImpl, maxResults = 10, onBytes }) {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) throw errorWithCode('CANCELLED', 'research cancelled');
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => controller.abort(errorWithCode('TIMEOUT', 'discovery timed out')), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'web_search', arguments: { query, max_results: maxResults } } }),
      redirect: 'manual',
      signal: controller.signal,
    });
    if (response.status === 429) throw errorWithCode('RATE_LIMITED', 'discovery provider rate limited the request');
    if (!response.ok) throw errorWithCode('PROVIDER_UNAVAILABLE', `discovery provider answered HTTP ${response.status}`);
    const raw = await readCappedText(response, onBytes);
    if ((response.headers.get('content-type') ?? '').includes('text/event-stream')) {
      const dataLines = raw.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).filter(Boolean);
      for (const data of [...dataLines].reverse()) { try { return JSON.parse(data); } catch { /* keep looking */ } }
      throw errorWithCode('BAD_RESPONSE', 'discovery provider returned an unreadable event stream');
    }
    try { return JSON.parse(raw); } catch { throw errorWithCode('BAD_RESPONSE', 'discovery provider returned invalid JSON'); }
  } catch (error) {
    if (error.code === 'RATE_LIMITED' || error.code === 'PROVIDER_UNAVAILABLE' || error.code === 'BAD_RESPONSE' || error.code === 'BUDGET_EXHAUSTED') throw error;
    if (signal?.aborted) throw errorWithCode('CANCELLED', 'research cancelled');
    if (error?.code === 'TIMEOUT' || controller.signal.reason?.code === 'TIMEOUT') throw errorWithCode('TIMEOUT', 'discovery timed out');
    throw errorWithCode('PROVIDER_UNAVAILABLE', 'discovery provider unreachable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function discoverDonsetch(query, options = {}) {
  const provider = PROVIDER_REGISTRY[0];
  const budget = options.budget ?? createBudget(options);
  const attempts = [];
  const failed = (code, error) => {
    attempts.push({ provider: provider.id, code, error });
    const status = code === 'CANCELLED' ? 'cancelled' : code === 'BUDGET_EXHAUSTED' ? 'budget_exhausted' : 'failed';
    return { provider: provider.id, status, code, candidates: [], dropped: 0, duplicates: 0, offered: 0, backends: [], attempts };
  };
  const statusInfo = providerStatus(options.policy, options, provider);
  if (!statusInfo.available) return failed('BLOCKED_BY_POLICY', statusInfo.reason ?? 'discovery provider is not available under the current policy');
  let endpoint;
  try { endpoint = provider.endpointOf(options); const parsed = new URL(endpoint); if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) throw new Error('bad endpoint'); } catch { return failed('BAD_INPUT', 'discovery endpoint is invalid or embeds credentials'); }
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed) return failed('BAD_INPUT', 'discovery requires a non-empty query');
  if (budget.cancelled()) return failed('CANCELLED', 'research cancelled');
  if (budget.exhausted()) return failed('BUDGET_EXHAUSTED', 'research budget exhausted');
  const remaining = budget.remainingMs();
  const requested = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30_000;
  const timeoutMs = Math.max(1, Math.min(requested, Number.isFinite(remaining) ? remaining : requested));
  let payload;
  budget.recordAttempts(1);
  try {
    payload = await callDonsetchSearch(trimmed, {
      endpoint,
      timeoutMs,
      signal: budget.signal,
      fetchImpl: options.fetchImpl ?? fetch,
      maxResults: Number.isSafeInteger(options.maxCandidates) && options.maxCandidates > 0 ? Math.min(options.maxCandidates, 20) : 10,
      onBytes: (count) => { budget.recordResponseBytes(count); return budget.responseBytes < budget.maxResponseBytes; },
    });
  } catch (error) {
    const code = budget.cancelled() ? 'CANCELLED' : budget.exhausted() ? 'BUDGET_EXHAUSTED' : (error.code || 'PROVIDER_UNAVAILABLE');
    return failed(code === 'CANCELLED' || code === 'BUDGET_EXHAUSTED' ? code : (error.code || 'PROVIDER_UNAVAILABLE'), error.message);
  }
  if (payload?.error) return failed('PROVIDER_UNAVAILABLE', 'discovery provider reported an error');
  if (!payload || payload.jsonrpc !== '2.0' || payload.id !== 1) return failed('BAD_RESPONSE', 'discovery provider returned a mismatched JSON-RPC response');
  if (payload.result?.isError === true) return failed('BAD_RESPONSE', 'discovery provider reported a tool error');
  if (!Array.isArray(payload?.result?.content)) return failed('BAD_RESPONSE', 'discovery provider returned an unreadable payload');
  const blocks = payload.result.content;
  const text = blocks.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('\n');
  const meta = parseMeta(text);
  if (!meta || meta.ok === false || !Array.isArray(meta.results)) return failed('BAD_RESPONSE', 'discovery provider returned an unreadable payload');
  const titlesByRank = new Map();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\.\s+\S+\s+·\s+(.+)$/.exec(line);
    if (!match) continue;
    const head = match[2].split(' · ')[0];
    const cut = head.lastIndexOf(' : ');
    titlesByRank.set(Number(match[1]), cut > 0 ? head.slice(0, cut).trim() : head.trim());
  }
  const limit = Number.isSafeInteger(options.maxCandidates) && options.maxCandidates >= 0 ? Math.min(options.maxCandidates, 20) : 10;
  const rankedAll = meta.results.filter((item) => item && typeof item.url === 'string');
  const offered = rankedAll.length;
  const ranked = rankedAll
    .map((item, index) => ({ item, index, rank: typeof item.rank === 'number' ? item.rank : Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item);
  const candidates = [];
  const seen = new Set();
  let dropped = 0;
  let duplicates = 0;
  for (const item of ranked) {
    if (candidates.length >= limit) break;
    const url = validCandidateUrl(item.url);
    if (!url) { dropped += 1; continue; }
    const key = candidateKey(url);
    if (seen.has(key)) { duplicates += 1; continue; }
    seen.add(key);
    candidates.push({
      url,
      title: redactText(titlesByRank.get(item.rank) ?? ''),
      rank: typeof item.rank === 'number' ? item.rank : 0,
      sourceType: typeof item.source_type === 'string' ? redactText(item.source_type) : null,
      provider: provider.id,
    });
  }
  candidates.sort((a, b) => a.rank - b.rank);
  const backends = (Array.isArray(meta.sources) ? meta.sources : [])
    .filter((source) => source && typeof source.id === 'string')
    .map((source) => ({ id: redactText(source.id), status: typeof source.status === 'string' && source.status.trim() ? redactText(source.status).trim().toLowerCase() : 'unknown' }));
  attempts.push({ provider: provider.id, code: 'OK', error: null });
  return { provider: provider.id, status: 'complete', code: null, candidates, dropped, duplicates, offered, backends, attempts };
}

export async function discover(query, options = {}) {
  const available = PROVIDER_REGISTRY.find((provider) => providerStatus(options.policy, options, provider).available);
  if (available) return available.discover(query, options);
  return {
    provider: null,
    status: 'failed',
    code: 'NO_SEARCH_PROVIDER',
    candidates: [],
    dropped: 0,
    duplicates: 0,
    offered: 0,
    backends: [],
    attempts: [{ provider: 'registry', code: 'NO_SEARCH_PROVIDER', error: 'no discovery provider is available under the current policy' }],
  };
}
