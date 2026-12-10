#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { lookup as dnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const DEFAULT_MAX_BYTES = 2_000_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const DNS_TIMEOUT_MS = 2_000;
const MAX_REDIRECTS = 5;
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'ref', 'referrer']);
// Values of these query parameters are masked in citations; the parameter name stays visible.
const SENSITIVE_PARAMS = new Set(['access_token', 'token', 'api_key', 'apikey', 'api-key', 'api_token', 'x-api-key', 'key', 'access-key', 'access_key', 'secret', 'client_secret', 'password', 'passwd', 'auth', 'authorization', 'session', 'sessionid', 'sig', 'signature', 'id_token', 'refresh_token']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// A gated destination is an access decision, not a provider outage: escalate no further.
const GATED_STATUSES = new Set([401, 403, 407, 429]);
const STOP_CODES = new Set(['GATED_DESTINATION', 'UNSAFE_DESTINATION', 'CHALLENGE_PAGE']);
const STOP_ERROR_NAMES = { GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination', CHALLENGE_PAGE: 'challenge_page' };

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
  const [a, b, c, d] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    // 192.0.0.0/24 is IETF protocol assignments (not globally reachable) except the .9/.10 anycast services.
    || (a === 192 && b === 0 && ((c === 0 && d !== 9 && d !== 10) || c === 2)) || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113) || (a === 192 && b === 88 && c === 99);
}

// Dotted-quad tails (::ffff:127.0.0.1) arrive unnormalized from DNS, so they are parsed here.
function ipv6Bytes(address) {
  const bare = String(address).split('%')[0];
  const halves = bare.split('::');
  if (halves.length > 2) return null;
  const expand = (groups) => {
    const copy = [...groups];
    const last = copy[copy.length - 1];
    if (last && last.includes('.')) {
      const octets = last.split('.').map(Number);
      if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
      copy.splice(copy.length - 1, 1, ((octets[0] << 8) | octets[1]).toString(16), ((octets[2] << 8) | octets[3]).toString(16));
    }
    return copy;
  };
  const head = expand(halves[0] ? halves[0].split(':') : []);
  if (!head) return null;
  let groups = head;
  if (halves.length === 2) {
    const tail = expand(halves[1] ? halves[1].split(':') : []);
    if (!tail) return null;
    // "::" must compress at least one group.
    if (head.length + tail.length > 7) return null;
    groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  }
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    const value = parseInt(group, 16);
    bytes.push((value >> 8) & 255, value & 255);
  }
  return bytes;
}

// Ranges follow the IANA IPv6 special-purpose registry; only non-globally-reachable space is blocked.
function isPrivateIpv6(address) {
  const bytes = ipv6Bytes(address);
  if (!bytes) return true; // malformed answers fail closed
  const embedded = (offset) => isPrivateIpv4(bytes.slice(offset, offset + 4).join('.'));
  const zero = (from, to) => bytes.slice(from, to).every((byte) => byte === 0);
  if (zero(0, 16)) return true; // :: unspecified
  if (zero(0, 15) && bytes[15] === 1) return true; // ::1 loopback
  if ((bytes[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true; // fe80::/10 link local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) return true; // fec0::/10 deprecated site-local
  if (bytes[0] === 0xff) return true; // ff00::/8 multicast
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return embedded(2); // 2002::/16 6to4 carries IPv4
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true; // 2001:db8::/32 documentation
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    if (bytes[2] === 0x00 && bytes[3] === 0x02 && zero(4, 6)) return true; // 2001:2::/48 benchmarking
    if (bytes[2] === 0x00 && (bytes[3] & 0xf0) === 0x10) return true; // 2001:10::/28 ORCHID
    if (bytes[2] === 0x00 && (bytes[3] & 0xf0) === 0x20) return true; // 2001:20::/28 ORCHIDv2
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true; // 2001::/32 Teredo
  if (bytes[0] === 0x01 && zero(1, 8)) return true; // 100::/64 discard-only
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    if (zero(4, 12)) return embedded(12); // 64:ff9b::/96 NAT64
    return true; // 64:ff9b:1::/48 local-use NAT64
  }
  if (bytes[0] === 0x5f && bytes[1] === 0x00) return true; // 5f00::/16 segment routing
  if (bytes[0] === 0x3f && bytes[1] === 0xff && (bytes[2] & 0xf0) === 0) return true; // 3fff::/20 documentation
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return embedded(12); // ::ffff:0:0/96 IPv4-mapped
  if (zero(0, 12)) return embedded(12); // ::/96 IPv4-compatible
  // Global unicast is 2000::/3; anything else (reserved, unallocated) is not public.
  if ((bytes[0] & 0xe0) !== 0x20) return true;
  return false;
}

function isPrivateAddress(address) {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true; // malformed fails closed
}

function isLocalHostname(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local');
}

// Resolves once and returns the addresses every later connection is pinned to, so a second
// DNS answer cannot redirect the request. Empty, malformed or mixed answers fail closed.
async function resolveDestination(url, { allowPrivateNetwork = false, lookupImpl = dnsLookup } = {}) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host);
  let entries;
  if (literal) entries = [{ address: host, family: literal }];
  else {
    if (!allowPrivateNetwork && isLocalHostname(url.hostname)) throw errorWithCode('UNSAFE_DESTINATION', `destination is not public: ${url.hostname}`);
    let timer;
    try {
      entries = await Promise.race([
        lookupImpl(host, { all: true, verbatim: true }),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), DNS_TIMEOUT_MS); }),
      ]);
    } catch {
      throw errorWithCode('DNS_FAILED', `dns lookup failed: ${url.hostname}`);
    } finally { clearTimeout(timer); }
  }
  if (!Array.isArray(entries) || entries.length === 0) throw errorWithCode('UNSAFE_DESTINATION', `destination did not resolve: ${url.hostname}`);
  const addresses = entries.map((entry) => {
    const address = entry && typeof entry.address === 'string' ? entry.address : '';
    const family = isIP(address);
    if (!family) throw errorWithCode('UNSAFE_DESTINATION', `destination resolved to a malformed address: ${url.hostname}`);
    return { address, family };
  });
  if (!allowPrivateNetwork && addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw errorWithCode('UNSAFE_DESTINATION', `destination resolves to a private address: ${url.hostname}`);
  }
  return addresses;
}

// Public research destinations only. Explicitly configured provider endpoints pass
// allowPrivateNetwork, because pointing at 127.0.0.1 is their normal deployment.
export async function assertPublicDestination(value, options = {}) {
  const url = parseHttpUrl(value);
  if (url.username || url.password) throw errorWithCode('UNSAFE_DESTINATION', 'destination must not embed credentials');
  await resolveDestination(url, options);
  return url;
}

export function canonicalizeUrl(value) {
  const url = parseHttpUrl(value);
  // Userinfo is always a credential, never part of the resource identity.
  url.username = '';
  url.password = '';
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('utm_') || TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.toString();
}

function redactUrl(value) {
  const url = new URL(value);
  url.username = '';
  url.password = '';
  for (const key of [...url.searchParams.keys()]) {
    if (SENSITIVE_PARAMS.has(key.toLowerCase())) url.searchParams.set(key, '<redacted>');
  }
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

// Source freshness only: a recent retrieval never makes a source look recently published.
export function freshness({ publishedAt = null, updatedAt = null, now = new Date().toISOString(), maxAgeDays = 30 } = {}) {
  const sourceTime = parseDate(updatedAt) ?? parseDate(publishedAt);
  const nowTime = parseDate(now);
  if (sourceTime === null || nowTime === null || sourceTime > nowTime) return { status: 'unknown', ageDays: null };
  const ageDays = Math.floor((nowTime - sourceTime) / 86_400_000);
  return { status: ageDays <= Number(maxAgeDays) ? 'fresh' : 'stale', ageDays };
}

export function retrievalAge({ retrievedAt, now = new Date().toISOString() } = {}) {
  const at = parseDate(retrievedAt);
  const nowTime = parseDate(now);
  if (at === null || nowTime === null || at > nowTime) return { at: retrievedAt ?? null, ageDays: null };
  return { at: retrievedAt, ageDays: Math.floor((nowTime - at) / 86_400_000) };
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
    const fingerprint = `text:${textFingerprint(record.text)}`;
    // A masked URL can collide for different content: keep both texts under a distinct key.
    const key = byKey.has(record.url) && textFingerprint(byKey.get(record.url).text) !== textFingerprint(record.text) ? `${record.url}#${fingerprint}` : record.url;
    const existing = byFingerprint.get(fingerprint) || byKey.get(key);
    if (!existing) {
      record.providers = [...new Set([record.provider, ...(record.providers || [])].filter(Boolean))];
      byKey.set(key, record);
      byFingerprint.set(fingerprint, record);
      continue;
    }
    // Every alias of a merged record resolves to it, not only the first URL.
    if (!byKey.has(record.url)) byKey.set(record.url, existing);
    existing.providers = [...new Set([...existing.providers, record.provider, ...(record.providers || [])].filter(Boolean))];
    // Only advertise an alias that actually resolves to this record.
    if (byKey.get(record.url) === existing) existing.duplicateUrls = [...new Set([...(existing.duplicateUrls || []), record.url])];
    if (record.attempts || existing.attempts) existing.attempts = [...(existing.attempts || []), ...(record.attempts || [])];
  }
  // Alias keys can point at the same record; keep one entry per record in first-seen order.
  return [...new Set(byKey.values())];
}

export function boundContext(records, { maxResults = 20, maxChars = 12_000 } = {}) {
  const result = [];
  let remaining = Math.max(0, Number(maxChars) || 0);
  let truncated = false;
  for (const record of records.slice(0, Math.max(0, Number(maxResults) || 0))) {
    if (remaining <= 0) break; // omitted already reports the dropped records
    const text = normalizeText(record.text);
    const clipped = text.length > remaining;
    const nextText = clipped ? `${text.slice(0, Math.max(0, remaining - 1))}…` : text;
    result.push({ ...record, text: nextText });
    remaining -= nextText.length;
    truncated ||= clipped;
  }
  return { records: result, truncated, omitted: Math.max(0, records.length - result.length) };
}

const BINARY_CONTENT_TYPE = /^(application\/(pdf|octet-stream|zip|gzip|vnd\.)|image\/|audio\/|video\/)/i;
// Gate-specific strings may appear anywhere; a bare "captcha" needs structure and brevity.
const CHALLENGE_STRONG = /just a moment|checking your browser|cf-challenge|verify you are human|enable javascript and cookies/i;
const CHALLENGE_WEAK = /captcha/i;
const LOGIN_PATTERN = /sign in|log in|login|password|authentication required|continue|username|forgot/i;

function looksBinary(contentType, bytes) {
  // Textual JSON/XML only: "openxmlformats" is a binary vendor type, not XML.
  const essence = contentType.split(';')[0].trim();
  const textual = essence === 'application/json' || essence === 'application/xml' || /\+(json|xml)$/.test(essence);
  if (!textual && BINARY_CONTENT_TYPE.test(essence)) return true;
  const b = bytes;
  return (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) // %PDF
    || (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) // ZIP
    || (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) // PNG
    || (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) // GIF
    || (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) // JPEG
    || (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b) // gzip
    || (b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0); // OLE document
}

// Structural signals only: a short page is not rejected for being short.
function classifyHtml({ html, text, title }) {
  const hasPasswordField = /<input[^>]+type=["']?password/i.test(html);
  const looksLikeShell = /<script/i.test(html) || /id=["']?(root|app|__next|svelte)/i.test(html);
  if (hasPasswordField && (LOGIN_PATTERN.test(text) || (/<form/i.test(html) && text.length < 400))) return 'login-wall';
  // A gate title is decisive on a short page or when the HTML carries challenge markers;
  // the same words in a long essay are not.
  const challengeMarkers = /cf-challenge|challenge-platform|_cf_chl|ray id|turnstile/i.test(html);
  if (/attention required|just a moment|checking your browser|cf-challenge/i.test(title) && (text.length < 600 || challengeMarkers)) return 'challenge';
  if (text.length < 600 && CHALLENGE_STRONG.test(text)) return 'challenge';
  if (CHALLENGE_WEAK.test(text) && text.length < 600 && (/<form/i.test(html) || /id=["']?(root|app|__next|svelte)/i.test(html) || challengeMarkers)) return 'challenge';
  if (/\b(loading|please wait)\b/i.test(text) && text.length < 60 && looksLikeShell) return 'js-shell';
  if (!text) {
    if (/<script[^>]+src=/i.test(html) || /id=["']?(root|app|__next|svelte)/i.test(html)) return 'js-shell';
    return 'empty';
  }
  return 'content';
}

function hasValue(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

function jsonError(payload) {
  if (Array.isArray(payload)) return payload.length > 0 && payload.every((entry) => entry && typeof entry === 'object' && (hasValue(entry.error) || hasValue(entry.errors) || entry.status === 'error'));
  if (!payload || typeof payload !== 'object') return false;
  return hasValue(payload.error) || hasValue(payload.errors) || payload.success === false || payload.ok === false
    || payload.status === 'error' || (typeof payload.status === 'number' && payload.status >= 400);
}

function payloadText(payload) {
  if (typeof payload === 'string') return payload;
  if (!payload || typeof payload !== 'object') return '';
  if (Array.isArray(payload) ? payload.length === 0 : Object.keys(payload).length === 0) return '';
  for (const key of ['text', 'content', 'markdown', 'body']) {
    if (typeof payload[key] === 'string' && payload[key].trim()) return payload[key];
  }
  return JSON.stringify(payload);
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

function transportError(error) {
  if (error?.code === 'TIMEOUT' || error?.code === 'RESPONSE_TOO_LARGE') return error;
  if (error?.name === 'AbortError') return errorWithCode('TIMEOUT', 'request timed out');
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,32}$/.test(error.code) ? error.code : 'TRANSPORT_FAILED';
  return errorWithCode(code, `transport failed: ${code}`);
}

// node:http(s) with the validated addresses pinned in `lookup`: the URL hostname still supplies
// the Host header and TLS SNI, and certificates are still validated against it.
function pinnedRequest(url, init, { addresses, timeoutMs, maxBytes, signal }) {
  return new Promise((resolve, reject) => {
    if (timeoutMs <= 0) { reject(errorWithCode('TIMEOUT', 'request timed out')); return; }
    const client = url.protocol === 'https:' ? https : http;
    const body = init.body === undefined || init.body === null ? null : String(init.body);
    const headers = { ...(init.headers || {}) };
    if (body !== null && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-length')) headers['content-length'] = Buffer.byteLength(body);
    let cursor = 0;
    const pinnedLookup = (hostname, options, callback) => {
      if (options?.all) { callback(null, addresses.map(({ address, family }) => ({ address, family }))); return; }
      const target = addresses[cursor++ % addresses.length];
      callback(null, target.address, target.family);
    };
    let settled = false;
    const finish = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    const req = client.request(url, { method: init.method || 'GET', headers, lookup: pinnedLookup, signal }, (res) => {
      const status = res.statusCode || 0;
      const headers = { get: (name) => res.headers[String(name).toLowerCase()] ?? null };
      // Only a successful body is needed; a gated or redirect body must never delay or mask the status.
      if (status < 200 || status >= 300) {
        res.on('error', () => {});
        finish(resolve, { status, headers, body: '', raw: Buffer.alloc(0), url: url.toString() });
        res.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) { res.destroy(); finish(reject, errorWithCode('RESPONSE_TOO_LARGE', `response exceeds ${maxBytes} bytes`)); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        finish(resolve, { status, headers, body: raw.toString('utf8'), raw, url: url.toString() });
      });
      res.on('error', (error) => finish(reject, transportError(error)));
    });
    req.on('error', (error) => finish(reject, transportError(error)));
    req.setTimeout(timeoutMs, () => req.destroy(errorWithCode('TIMEOUT', 'request timed out')));
    if (body !== null) req.write(body);
    req.end();
  });
}

async function request(url, init = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, allowPrivateNetwork = false, lookupImpl = dnsLookup } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const deadline = Date.now() + timeoutMs;
  try {
    let current = parseHttpUrl(url);
    let currentInit = { ...init };
    // Trusted provider endpoints may reach private addresses, but only on their own origin.
    const trustedOrigin = allowPrivateNetwork ? current.origin : null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (current.username || current.password) throw errorWithCode('UNSAFE_DESTINATION', 'destination must not embed credentials');
      const trusted = trustedOrigin !== null && current.origin === trustedOrigin;
      const addresses = await resolveDestination(current, { allowPrivateNetwork: trusted, lookupImpl });
      const response = await pinnedRequest(current, currentInit, { addresses, timeoutMs: deadline - Date.now(), maxBytes, signal: controller.signal });
      if (GATED_STATUSES.has(response.status)) throw errorWithCode('GATED_DESTINATION', `HTTP ${response.status}: destination requires authorization`);
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw errorWithCode('BAD_REDIRECT', `HTTP ${response.status} without a location from ${safeOrigin(current)}`);
        let next;
        try { next = new URL(location, current); } catch { throw errorWithCode('BAD_REDIRECT', `malformed redirect from ${safeOrigin(current)}`); }
        if (!/^https?:$/.test(next.protocol)) throw errorWithCode('UNSAFE_DESTINATION', 'redirect must stay on http or https');
        if (current.protocol === 'https:' && next.protocol === 'http:') throw errorWithCode('UNSAFE_DESTINATION', 'redirect would downgrade https to http');
        // A provider endpoint only follows its own origin; never send its credentials or body elsewhere.
        if (trustedOrigin !== null && next.origin !== current.origin) throw errorWithCode('UNSAFE_DESTINATION', 'provider redirect left its configured origin');
        if (next.origin !== current.origin) {
          const headers = Object.fromEntries(Object.entries(currentInit.headers || {}).filter(([key]) => !/^(authorization|cookie)$/i.test(key)));
          currentInit = { ...currentInit, headers };
          if (currentInit.body !== undefined) { const { body, ...rest } = currentInit; currentInit = { ...rest, method: 'GET' }; }
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentInit.method === 'POST')) {
          const { body, ...rest } = currentInit;
          currentInit = { ...rest, method: 'GET' };
        }
        current = next;
        continue;
      }
      if (response.status < 200 || response.status >= 300) throw errorWithCode('HTTP_ERROR', `HTTP ${response.status} from ${safeOrigin(current)}`);
      return { response, body: response.body };
    }
    throw errorWithCode('TOO_MANY_REDIRECTS', `too many redirects (more than ${MAX_REDIRECTS}) from ${safeOrigin(url)}`);
  } finally {
    clearTimeout(timer);
  }
}

function providerRecord({ url, provider, title, text, retrievedAt, maxAgeDays, updatedAt = null }) {
  // Every identity field is masked, not only the citation: an empty title falls back to the URL.
  const canonicalUrl = redactUrl(canonicalizeUrl(url));
  const displayTitle = normalizeText(title) || canonicalUrl;
  return {
    url: canonicalUrl,
    title: displayTitle,
    text: normalizeText(text),
    provider,
    sourceType: classifySource(canonicalUrl),
    retrievedAt,
    freshness: freshness({ updatedAt, maxAgeDays }),
    retrieval: retrievalAge({ retrievedAt }),
    citation: { url: canonicalUrl, title: displayTitle, retrievedAt },
  };
}

function parseJson(body, label) {
  try { return JSON.parse(body); } catch { throw errorWithCode('MALFORMED_JSON', `${label} returned malformed JSON`); }
}

function markdownText(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  for (const key of ['raw_markdown', 'fit_markdown', 'markdown_with_citations', 'references_markdown']) {
    if (typeof value[key] === 'string' && value[key].trim()) return value[key];
  }
  return '';
}

// Crawl4AI answers with a results array; a result is evidence only when it is
// successful and belongs to the URL that was requested.
function crawlPayload(payload, requestedUrl) {
  if (payload && !Array.isArray(payload) && payload.success === false) throw errorWithCode('PROVIDER_FAILED', 'crawl4ai reported an unsuccessful crawl');
  const candidates = Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [payload];
  if (!candidates.length || candidates.every((entry) => !entry)) throw errorWithCode('EMPTY_CONTENT', 'crawl4ai returned no results');
  const wanted = canonicalizeUrl(requestedUrl);
  const matched = candidates.find((entry) => {
    if (!entry || typeof entry.url !== 'string') return false;
    try { return canonicalizeUrl(entry.url) === wanted; } catch { return false; }
  });
  const item = matched || (candidates.length === 1 && !candidates[0]?.url ? candidates[0] : null);
  if (!item) throw errorWithCode('URL_MISMATCH', 'crawl4ai returned a different source URL');
  if (item.success === false) throw errorWithCode('PROVIDER_FAILED', 'crawl4ai reported an unsuccessful result');
  const text = markdownText(item.markdown) || markdownText(item)
    || [item.content, item.text].find((value) => typeof value === 'string' && value.trim())
    || (typeof item.html === 'string' ? htmlText(item.html) : '');
  if (!text.trim()) throw errorWithCode('EMPTY_CONTENT', 'crawl4ai returned no text');
  return { url: matched ? item.url : requestedUrl, title: item.title || item.metadata?.title || '', text };
}

async function fetchHttp(url, options) {
  const { response, body } = await request(url, { headers: { accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' } }, options);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const finalUrl = response.url || url;
  const updatedAt = response.headers.get('last-modified');
  if (!body.trim()) throw errorWithCode('EMPTY_CONTENT', 'http returned an empty body');
  let jsonPayload;
  let isJson = false;
  if (contentType.includes('json') || /^[\[{]/.test(body.trimStart())) {
    try { jsonPayload = JSON.parse(body); isJson = true; } catch {
      if (contentType.includes('json')) throw errorWithCode('MALFORMED_JSON', 'http returned malformed JSON');
    }
  }
  if (isJson) {
    if (jsonError(jsonPayload)) throw errorWithCode('PROVIDER_FAILED', 'http JSON response is an application-level error');
    const text = payloadText(jsonPayload);
    if (!text.trim()) throw errorWithCode('EMPTY_CONTENT', 'http JSON response carried no text');
    return providerRecord({ url: finalUrl, provider: 'http', title: jsonPayload?.title || '', text, retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays, updatedAt });
  }
  if (looksBinary(contentType, response.raw || Buffer.alloc(0))) throw errorWithCode('UNSUPPORTED_FORMAT', 'http returned a binary document');
  const title = htmlTitle(body);
  const text = htmlText(body);
  const kind = classifyHtml({ html: body, text, title });
  // An authentication page is an access decision, not an outage: escalate no further.
  if (kind === 'login-wall') throw errorWithCode('GATED_DESTINATION', 'destination returned an authentication page');
  if (kind === 'challenge') throw errorWithCode('CHALLENGE_PAGE', 'destination returned a challenge page');
  if (kind === 'js-shell') throw errorWithCode('JS_SHELL', 'destination returned an empty JavaScript shell');
  if (kind === 'empty') throw errorWithCode('EMPTY_CONTENT', 'http returned no readable text');
  return providerRecord({ url: finalUrl, provider: 'http', title, text, retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays, updatedAt });
}

async function fetchCrawl4ai(url, options) {
  if (!options.crawl4aiUrl || !options.crawl4aiToken) throw errorWithCode('PROVIDER_NOT_CONFIGURED', 'Crawl4AI is not configured');
  const { body } = await request(options.crawl4aiUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${options.crawl4aiToken}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ urls: [url] }),
  }, { ...options, allowPrivateNetwork: true });
  const payload = parseJson(body, 'crawl4ai');
  const extracted = crawlPayload(payload, url);
  return providerRecord({ ...extracted, provider: 'crawl4ai', retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays });
}

async function fetchPlaywright(url, options) {
  if (!options.playwrightUrl || options.enablePlaywright !== true) throw errorWithCode('PROVIDER_DISABLED', 'Playwright fallback is disabled');
  const { body } = await request(options.playwrightUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ url }),
  }, { ...options, allowPrivateNetwork: true });
  const payload = parseJson(body, 'playwright');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw errorWithCode('PROVIDER_FAILED', 'playwright returned an invalid payload');
  if (payload.error || payload.success === false) throw errorWithCode('PROVIDER_FAILED', 'playwright reported an error');
  if (payload.url && canonicalizeUrl(payload.url) !== canonicalizeUrl(url)) throw errorWithCode('URL_MISMATCH', 'playwright returned a different source URL');
  const text = typeof payload.text === 'string' ? payload.text : typeof payload.markdown === 'string' ? payload.markdown : '';
  if (!text.trim()) throw errorWithCode('EMPTY_CONTENT', 'playwright returned no text');
  return providerRecord({ url, provider: 'playwright', title: payload.title || '', text, retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays });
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
    // Trusted-endpoint and test-only exemption. There is deliberately no environment bypass.
    allowPrivateNetwork: overrides.allowPrivateNetwork ?? false,
    lookupImpl: overrides.lookupImpl ?? dnsLookup,
  };
  await assertPublicDestination(url, { allowPrivateNetwork: options.allowPrivateNetwork, lookupImpl: options.lookupImpl });
  const attempts = [];
  let stopped = null;
  for (const [provider, fn] of [['http', fetchHttp], ['crawl4ai', fetchCrawl4ai], ['playwright', fetchPlaywright]]) {
    try {
      const record = await fn(url, options);
      if (!record.text) throw errorWithCode('EMPTY_CONTENT', `${provider} returned no text`);
      return { record, attempts };
    } catch (error) {
      attempts.push({ provider, code: error.code || 'PROVIDER_FAILED', error: safeFailureDescription(error) });
      if (STOP_CODES.has(error.code)) { stopped = error; break; }
    }
  }
  const error = new Error(stopped ? `${STOP_ERROR_NAMES[stopped.code] || 'unsafe_destination'}: ${safeOrigin(url)}` : `provider_unavailable: ${safeOrigin(url)}`);
  error.code = stopped?.code || 'PROVIDER_UNAVAILABLE';
  error.attempts = attempts;
  throw error;
}

// Stable codes and bounded descriptions only: upstream messages and bodies may carry secrets.
function safeFailureDescription(error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : '';
  switch (code) {
    case 'GATED_DESTINATION': return 'destination requires authorization';
    case 'UNSAFE_DESTINATION': return 'destination is not allowed';
    case 'INVALID_DESTINATION': return 'destination is invalid';
    case 'DNS_FAILED': return 'dns lookup failed';
    case 'TIMEOUT': return 'request timed out';
    case 'RESPONSE_TOO_LARGE': return 'response exceeded the size limit';
    case 'TOO_MANY_REDIRECTS': return 'too many redirects';
    case 'BAD_REDIRECT': return 'invalid redirect';
    case 'HTTP_ERROR': return 'upstream returned an error status';
    case 'MALFORMED_JSON': return 'provider returned malformed JSON';
    case 'PROVIDER_NOT_CONFIGURED': return 'provider is not configured';
    case 'PROVIDER_DISABLED': return 'provider is disabled';
    case 'EMPTY_CONTENT': return 'provider returned no text';
    case 'UNSUPPORTED_FORMAT': return 'provider returned an unsupported format';
    case 'URL_MISMATCH': return 'provider returned a different source URL';
    case 'JS_SHELL': return 'provider returned an empty JavaScript shell';
    case 'CHALLENGE_PAGE': return 'provider returned a challenge page';
    case 'PROVIDER_FAILED': return 'provider reported a failure';
    default: return code ? `request failed: ${code}` : 'request failed';
  }
}

export async function collect(urls, options = {}) {
  const records = [];
  const failures = [];
  for (const url of urls) {
    try {
      const { record, attempts } = await fetchResearch(url, options);
      // A later provider answering does not erase the failed attempts before it.
      records.push({ ...record, attempts });
    } catch (error) { failures.push({ url: safeOrigin(url), code: error.code || 'FETCH_FAILED', attempts: error.attempts || [] }); }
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

// Resolve symlinks: an installed npm bin is a symlink, and argv[1] keeps that path
// while import.meta.url is the real file. Without this the CLI would exit 0 silently.
function entryHref() {
  if (!process.argv[1]) return null;
  try { return pathToFileURL(realpathSync(process.argv[1])).href; } catch { return pathToFileURL(process.argv[1]).href; }
}

// Accept the raw path too: --preserve-symlinks-main keeps import.meta.url on the symlink.
const entry = entryHref();
const rawEntry = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (entry && (import.meta.url.toLowerCase() === entry.toLowerCase() || import.meta.url.toLowerCase() === rawEntry.toLowerCase())) {
  try {
    const { urls, options } = parseArgs(process.argv.slice(2));
    if (options.help) { console.log('Usage: node skills/pi-data-search/bin/search.mjs --url <http(s)://...> [--url <...>] [--json]'); process.exit(0); }
    const result = await collect(urls, options);
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else for (const record of result.records) console.log(`[${record.provider}] ${record.title}\n${record.citation.url}\n${record.text}\n`);
    if (!result.records.length && result.failures.length) {
      const error = { GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination', CHALLENGE_PAGE: 'challenge_page' }[result.failures[0].code] || 'provider_unavailable';
      if (!options.json) console.error(JSON.stringify({ error, failures: result.failures }, null, 2));
      else console.error(JSON.stringify({ error, failures: result.failures }));
      process.exitCode = 1;
    }
  } catch (error) {
    const named = { PROVIDER_UNAVAILABLE: 'provider_unavailable', GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination', CHALLENGE_PAGE: 'challenge_page', INVALID_DESTINATION: 'invalid_request' };
    const output = { error: named[error.code] || 'invalid_request', message: error.message };
    if (error.attempts) output.attempts = error.attempts;
    console.error(JSON.stringify(output));
    process.exitCode = 1;
  }
}
