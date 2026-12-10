#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const DEFAULT_MAX_BYTES = 2_000_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'ref', 'referrer']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// A gated destination is an access decision, not a provider outage: escalate no further.
const GATED_STATUSES = new Set([401, 403, 407, 429]);
const STOP_CODES = new Set(['GATED_DESTINATION', 'UNSAFE_DESTINATION']);

function errorWithCode(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function parseHttpUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw errorWithCode('INVALID_DESTINATION', 'url is not a valid URL'); }
  if (!/^https?:$/.test(url.protocol)) throw errorWithCode('UNSAFE_DESTINATION', 'url must use http or https');
  return url;
}

// Never echo userinfo, query parameters or tokens: they routinely carry credentials.
function safeOrigin(value) {
  try { const url = new URL(String(value)); return `${url.protocol}//${url.host}`; } catch { return '<invalid url>'; }
}

function isPrivateIpv4(address) {
  const [a, b, c] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113) || (a === 192 && b === 88 && c === 99);
}

function ipv6Bytes(address) {
  const [head, tail] = address.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail === undefined ? [] : tail ? tail.split(':') : [];
  const groups = [...headGroups, ...Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0'), ...tailGroups];
  return groups.flatMap((group) => { const value = parseInt(group || '0', 16); return [(value >> 8) & 255, value & 255]; });
}

function isPrivateIpv6(address) {
  const bytes = ipv6Bytes(address);
  if (bytes.length !== 16) return false;
  const embedded = (offset) => isPrivateIpv4(bytes.slice(offset, offset + 4).join('.'));
  const zero = (from, to) => bytes.slice(from, to).every((byte) => byte === 0);
  if (zero(0, 16)) return true;
  if (zero(0, 15) && bytes[15] === 1) return true;
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xff) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return embedded(2);
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  if (bytes[0] === 0x01 && zero(1, 8)) return true;
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return embedded(12);
  if (zero(0, 12)) return embedded(12);
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zero(4, 12)) return embedded(12);
  return false;
}

function isPrivateAddress(address) {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return false;
}

function isLocalHostname(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local');
}

// Public research destinations only. Explicitly configured provider endpoints pass
// allowPrivateNetwork, because pointing at 127.0.0.1 is their normal deployment.
// shortcut: DNS is checked before the request, so a rebinding answer after the check is
// not covered; closing that needs the connection pinned to the checked address.
export async function assertPublicDestination(value, { allowPrivateNetwork = false } = {}) {
  const url = parseHttpUrl(value);
  if (url.username || url.password) throw errorWithCode('UNSAFE_DESTINATION', 'destination must not embed credentials');
  if (allowPrivateNetwork) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isLocalHostname(url.hostname)) throw errorWithCode('UNSAFE_DESTINATION', `destination is not public: ${url.hostname}`);
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((entry) => entry.address);
  if (addresses.some(isPrivateAddress)) throw errorWithCode('UNSAFE_DESTINATION', `destination resolves to a private address: ${url.hostname}`);
  return url;
}

export function canonicalizeUrl(value) {
  const url = parseHttpUrl(value);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.toString();
}

export function classifySource(value) {
  const host = parseHttpUrl(value).hostname.toLowerCase();
  if (host === 'github.com' || host.endsWith('.github.com') || host === 'raw.githubusercontent.com') return 'github';
  if (host.startsWith('docs.') || host.includes('developer') || host.includes('readthedocs')) return 'documentation';
  return 'web';
}

function parseDate(value) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

export function freshness({ retrievedAt, publishedAt = null, updatedAt = null, now = new Date().toISOString(), maxAgeDays = 30 } = {}) {
  const sourceTime = parseDate(updatedAt) ?? parseDate(publishedAt) ?? parseDate(retrievedAt);
  const nowTime = parseDate(now);
  if (sourceTime === null || nowTime === null || sourceTime > nowTime) return { status: 'unknown', ageDays: null };
  const ageDays = Math.floor((nowTime - sourceTime) / 86_400_000);
  return { status: ageDays <= Number(maxAgeDays) ? 'fresh' : 'stale', ageDays };
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function textFingerprint(value) {
  return createHash('sha256').update(normalizeText(value).toLowerCase()).digest('hex');
}

export function deduplicate(records) {
  const byKey = new Map();
  const byFingerprint = new Map();
  for (const input of records) {
    const record = { ...input, url: canonicalizeUrl(input.url) };
    const key = byKey.has(record.url) ? record.url : `text:${textFingerprint(record.text)}`;
    const existing = byKey.get(record.url) || byFingerprint.get(key);
    if (!existing) {
      record.providers = [...new Set([record.provider, ...(record.providers || [])].filter(Boolean))];
      byKey.set(record.url, record);
      byFingerprint.set(`text:${textFingerprint(record.text)}`, record);
      continue;
    }
    existing.providers = [...new Set([...existing.providers, record.provider, ...(record.providers || [])].filter(Boolean))];
    existing.duplicateUrls = [...new Set([...(existing.duplicateUrls || []), record.url])];
  }
  return [...byKey.values()];
}

export function boundContext(records, { maxResults = 20, maxChars = 12_000 } = {}) {
  const result = [];
  let remaining = Math.max(0, Number(maxChars) || 0);
  let truncated = false;
  for (const record of records.slice(0, Math.max(0, Number(maxResults) || 0))) {
    if (remaining <= 0) { truncated = true; break; }
    const text = normalizeText(record.text);
    const clipped = text.length > remaining;
    const nextText = clipped ? `${text.slice(0, Math.max(0, remaining - 1))}…` : text;
    result.push({ ...record, text: nextText });
    remaining -= nextText.length;
    truncated ||= clipped;
  }
  return { records: result, truncated, omitted: Math.max(0, records.length - result.length) };
}

function decodeEntities(value) {
  return value.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#39;/g, "'").replace(/&quot;/gi, '"');
}

function htmlText(html) {
  return normalizeText(decodeEntities(String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')));
}

function htmlTitle(html) {
  return normalizeText(decodeEntities(String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ''));
}

async function readBody(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`response exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function request(url, init = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, allowPrivateNetwork = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = String(url);
    let currentInit = init;
    // The trusted endpoint keeps its exemption across same-origin hops only.
    const trustedOrigin = allowPrivateNetwork ? new URL(String(url)).origin : null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await assertPublicDestination(current, { allowPrivateNetwork: trustedOrigin !== null && new URL(current).origin === trustedOrigin });
      const response = await fetch(current, { ...currentInit, signal: controller.signal, redirect: 'manual' });
      if (GATED_STATUSES.has(response.status)) {
        await response.body?.cancel();
        throw errorWithCode('GATED_DESTINATION', `HTTP ${response.status}: destination requires authorization`);
      }
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new Error(`HTTP ${response.status} without a location from ${safeOrigin(current)}`);
        const origin = new URL(current);
        const next = new URL(location, current);
        if (origin.protocol === 'https:' && next.protocol === 'http:') throw errorWithCode('UNSAFE_DESTINATION', 'redirect would downgrade https to http');
        if (next.origin !== origin.origin) {
          const headers = Object.fromEntries(Object.entries(currentInit.headers || {}).filter(([key]) => !/^(authorization|cookie)$/i.test(key)));
          currentInit = { ...currentInit, headers };
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentInit.method === 'POST')) {
          const { body, ...rest } = currentInit;
          currentInit = { ...rest, method: 'GET' };
        }
        current = next.toString();
        continue;
      }
      const body = await readBody(response, maxBytes);
      if (!response.ok) throw new Error(`HTTP ${response.status} from ${safeOrigin(current)}`);
      return { response, body };
    }
    throw new Error(`too many redirects (more than ${MAX_REDIRECTS}) from ${safeOrigin(url)}`);
  } finally {
    clearTimeout(timer);
  }
}

function providerRecord({ url, provider, title, text, retrievedAt, maxAgeDays }) {
  const canonicalUrl = canonicalizeUrl(url);
  return {
    url: canonicalUrl,
    title: normalizeText(title) || canonicalUrl,
    text: normalizeText(text),
    provider,
    sourceType: classifySource(canonicalUrl),
    retrievedAt,
    freshness: freshness({ retrievedAt, maxAgeDays }),
    citation: { url: canonicalUrl, title: normalizeText(title) || canonicalUrl, retrievedAt },
  };
}

function crawlPayload(payload, requestedUrl) {
  const candidates = Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [payload];
  const item = candidates.find((entry) => entry && (!entry.url || canonicalizeUrl(entry.url) === canonicalizeUrl(requestedUrl))) || candidates[0] || {};
  const text = item.markdown || item.content || item.text || item.html || '';
  return { url: item.url || requestedUrl, title: item.title || '', text: item.html ? htmlText(item.html) : text };
}

async function fetchHttp(url, options) {
  const { response, body } = await request(url, { headers: { accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' } }, options);
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('json')) {
    const payload = JSON.parse(body);
    return providerRecord({ url, provider: 'http', title: payload.title || '', text: payload.text || payload.content || JSON.stringify(payload), retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays });
  }
  return providerRecord({ url: response.url || url, provider: 'http', title: htmlTitle(body), text: htmlText(body), retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays });
}

async function fetchCrawl4ai(url, options) {
  if (!options.crawl4aiUrl || !options.crawl4aiToken) throw new Error('Crawl4AI is not configured');
  const { body } = await request(options.crawl4aiUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${options.crawl4aiToken}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ urls: [url] }),
  }, { ...options, allowPrivateNetwork: true });
  const payload = JSON.parse(body);
  const extracted = crawlPayload(payload, url);
  return providerRecord({ ...extracted, provider: 'crawl4ai', retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays });
}

async function fetchPlaywright(url, options) {
  if (!options.playwrightUrl || options.enablePlaywright !== true) throw new Error('Playwright fallback is disabled');
  const { body } = await request(options.playwrightUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ url }),
  }, { ...options, allowPrivateNetwork: true });
  const payload = JSON.parse(body);
  return providerRecord({ url: payload.url || url, provider: 'playwright', title: payload.title || '', text: payload.text || '', retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays });
}

export async function fetchResearch(url, overrides = {}) {
  const options = {
    timeoutMs: overrides.timeoutMs ?? boundedNumber(process.env.RESEARCH_HTTP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxBytes: overrides.maxBytes ?? boundedNumber(process.env.RESEARCH_MAX_BYTES, DEFAULT_MAX_BYTES),
    maxAgeDays: overrides.maxAgeDays ?? boundedNumber(process.env.RESEARCH_MAX_AGE_DAYS, 30),
    crawl4aiUrl: overrides.crawl4aiUrl ?? process.env.CRAWL4AI_URL ?? '',
    crawl4aiToken: overrides.crawl4aiToken ?? process.env.CRAWL4AI_API_TOKEN ?? '',
    playwrightUrl: overrides.playwrightUrl ?? process.env.PLAYWRIGHT_URL ?? '',
    enablePlaywright: overrides.enablePlaywright ?? process.env.RESEARCH_ENABLE_PLAYWRIGHT === '1',
    allowPrivateNetwork: overrides.allowPrivateNetwork ?? process.env.RESEARCH_ALLOW_PRIVATE_NETWORK === '1',
  };
  await assertPublicDestination(url, { allowPrivateNetwork: options.allowPrivateNetwork });
  const attempts = [];
  let stopped = null;
  for (const [provider, fn] of [['http', fetchHttp], ['crawl4ai', fetchCrawl4ai], ['playwright', fetchPlaywright]]) {
    try {
      const record = await fn(url, options);
      if (!record.text) throw new Error(`${provider} returned no text`);
      return { record, attempts };
    } catch (error) {
      attempts.push({ provider, code: error.code || 'PROVIDER_FAILED', error: String(error.message || error) });
      if (STOP_CODES.has(error.code)) { stopped = error; break; }
    }
  }
  const error = new Error(stopped ? `${stopped.code === 'GATED_DESTINATION' ? 'gated_destination' : 'unsafe_destination'}: ${safeOrigin(url)}` : `provider_unavailable: ${safeOrigin(url)}`);
  error.code = stopped?.code || 'PROVIDER_UNAVAILABLE';
  error.attempts = attempts;
  throw error;
}

export async function collect(urls, options = {}) {
  const records = [];
  const failures = [];
  for (const url of urls) {
    try { records.push((await fetchResearch(url, options)).record); }
    catch (error) { failures.push({ url: safeOrigin(url), code: error.code || 'FETCH_FAILED', attempts: error.attempts || [] }); }
  }
  const bounded = boundContext(deduplicate(records), options);
  return { records: bounded.records, failures, truncated: bounded.truncated, omitted: bounded.omitted };
}

function boundedInt(value, flag) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`${flag} expects a non-negative integer`);
  return number;
}

function boundedNumber(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function parseArgs(argv) {
  const urls = [];
  const options = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url') urls.push(argv[++i]);
    else if (arg === '--max-results') options.maxResults = boundedInt(argv[++i], '--max-results');
    else if (arg === '--max-chars') options.maxChars = boundedInt(argv[++i], '--max-chars');
    else if (arg === '--max-age-days') options.maxAgeDays = boundedInt(argv[++i], '--max-age-days');
    else if (arg === '--json') options.json = true;
    else if (arg === '--help') options.help = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  if (!options.help && !urls.length) throw new Error('usage: search.mjs --url <http(s)://...> [--url <...>] [--json]');
  return { urls, options };
}

if (process.argv[1] && import.meta.url.toLowerCase() === pathToFileURL(process.argv[1]).href.toLowerCase()) {
  try {
    const { urls, options } = parseArgs(process.argv.slice(2));
    if (options.help) { console.log('Usage: node skills/pi-data-search/bin/search.mjs --url <http(s)://...> [--url <...>] [--json]'); process.exit(0); }
    const result = await collect(urls, options);
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else for (const record of result.records) console.log(`[${record.provider}] ${record.title}\n${record.citation.url}\n${record.text}\n`);
    if (!result.records.length && result.failures.length) {
      const error = { GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination' }[result.failures[0].code] || 'provider_unavailable';
      if (!options.json) console.error(JSON.stringify({ error, failures: result.failures }, null, 2));
      else console.error(JSON.stringify({ error, failures: result.failures }));
      process.exitCode = 1;
    }
  } catch (error) {
    const named = { PROVIDER_UNAVAILABLE: 'provider_unavailable', GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination', INVALID_DESTINATION: 'invalid_request' };
    const output = { error: named[error.code] || 'invalid_request', message: error.message };
    if (error.attempts) output.attempts = error.attempts;
    console.error(JSON.stringify(output));
    process.exitCode = 1;
  }
}
