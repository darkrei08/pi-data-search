#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { realpathSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lookup as dnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBudget, resolveAllowHostedKeyless, serializedBytes } from './budget.mjs';
import { discover, PROVIDER_REGISTRY, providerStatus } from './discovery.mjs';
import { redactUrl, redactText } from './security.mjs';

export { redactUrl, redactText };

const DEFAULT_MAX_BYTES = 2_000_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const DNS_TIMEOUT_MS = 2_000;
const MAX_REDIRECTS = 5;
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'ref', 'referrer']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// A gated destination is an access decision, not a provider outage: escalate no further.
export const GATED_STATUSES = new Set([401, 403, 407, 429]);
export const STOP_CODES = new Set(['GATED_DESTINATION', 'UNSAFE_DESTINATION', 'CHALLENGE_PAGE', 'UNSUPPORTED_FORMAT']);
const STOP_ERROR_NAMES = { GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination', CHALLENGE_PAGE: 'challenge_page', UNSUPPORTED_FORMAT: 'unsupported_format' };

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
  if (zero(0, 12)) return true; // ::/96 IPv4-compatible (deprecated, not globally reachable)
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
async function resolveDestination(url, { allowPrivateNetwork = false, lookupImpl = dnsLookup, timeoutMs, signal } = {}) {
  if (url.username || url.password) throw errorWithCode('UNSAFE_DESTINATION', 'destination must not embed credentials');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host);
  let entries;
  if (literal) entries = [{ address: host, family: literal }];
  else {
    if (!allowPrivateNetwork && isLocalHostname(url.hostname)) throw errorWithCode('UNSAFE_DESTINATION', `destination is not public: ${url.hostname}`);
    if (timeoutMs !== undefined && timeoutMs <= 0) throw errorWithCode('TIMEOUT', `dns lookup timed out: ${url.hostname}`);
    let timer;
    let timedOut = false;
    let aborted = false;
    let onAbort;
    try {
      const abortPromise = signal ? new Promise((_, reject) => {
        onAbort = () => { aborted = true; reject(errorWithCode('CANCELLED', 'research cancelled')); };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }) : new Promise(() => {});
      entries = await Promise.race([
        lookupImpl(host, { all: true, verbatim: true }),
        new Promise((resolve) => { timer = setTimeout(() => { timedOut = true; resolve(null); }, Math.min(DNS_TIMEOUT_MS, timeoutMs > 0 ? timeoutMs : DNS_TIMEOUT_MS)); }),
        abortPromise,
      ]);
    } catch {
      if (aborted || signal?.aborted) throw signal?.reason?.code === 'TIMEOUT' ? errorWithCode('TIMEOUT', 'dns lookup timed out') : errorWithCode('CANCELLED', 'research cancelled');
      throw errorWithCode('DNS_FAILED', `dns lookup failed: ${url.hostname}`);
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
    if (timedOut) throw errorWithCode('TIMEOUT', `dns lookup timed out: ${url.hostname}`);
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


// Provider titles are free text: mask credential parameters in any URL they embed.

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
    if (byKey.get(record.url) === existing && record.url !== existing.url) existing.duplicateUrls = [...new Set([...(existing.duplicateUrls || []), record.url])];
    // Attempts describe failures before this record's provider for this URL; never import another URL's.
    if (record.url === existing.url && (record.attempts || existing.attempts)) existing.attempts = [...(existing.attempts || []), ...(record.attempts || [])];
  }
  // Alias keys can point at the same record; keep one entry per record in first-seen order.
  return [...new Set(byKey.values())];
}

// Intent ranking (PDS09-C): stable, score-only reordering of retrieved records.
// Signals come from the query plus each record's own URL/title/text; no new
// network or provider knowledge. Equal scores keep discovery order.
export function rankRecords(records, query) {
  if (typeof query !== 'string' || !query.trim()) return records;
  const lower = query.toLowerCase();
  const slug = lower.match(/(?:github\.com\/|^|\s)([\w.-]+)\/([\w.-]+)/)?.slice(1);
  const version = lower.match(/\d+\.\d+(?:\.\d+)?/)?.[0];
  const wantsDocs = Boolean(version) || /\b(docs?|documentation|api reference)\b/.test(lower);
  const scored = records.map((record, index) => {
    let score = 0;
    let host = '';
    let path = '';
    try { const u = new URL(record.citation?.url || record.url || ''); host = u.hostname; path = u.pathname.toLowerCase(); } catch { /* unparseable: URL signals stay 0 */ }
    const haystack = `${record.citation?.url || record.url || ''} ${record.title || ''} ${(record.text || '').slice(0, 4000)}`.toLowerCase();
    if (slug && host === 'github.com' && path.startsWith(`/${slug[0]}/${slug[1]}`)) score += 100;
    if (version && haystack.includes(version)) score += 80;
    if (wantsDocs && (host.startsWith('docs.') || path.includes('/docs/'))) score += 30;
    return { record, index, score };
  });
  if (!scored.some(({ score }) => score > 0)) return records;
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(({ record }) => record);
}

function serializedLength(value) {
  return JSON.stringify(String(value)).length - 2;
}

export function boundContext(records, { maxResults = 20, maxChars = 12_000 } = {}) {
  const result = [];
  let remaining = Math.max(0, Number(maxChars) || 0);
  let truncated = false;
  const sliced = records.slice(0, Math.max(0, Number(maxResults) || 0));
  for (let index = 0; index < sliced.length; index += 1) {
    const record = sliced[index];
    if (remaining <= 0) break; // omitted already reports the dropped records
    // Fixed identity fields count against the same output budget as titles and text.
    // Serialized skeleton cost: every field except title/text bodies counts, not only URLs.
    let fixedCost;
    try {
      const skeleton = { ...record, text: '' };
      if (record.title !== undefined) skeleton.title = '';
      if (record.citation?.title !== undefined) skeleton.citation = { ...record.citation, title: '' };
      fixedCost = JSON.stringify(skeleton).length;
    } catch {
      fixedCost = Number.MAX_SAFE_INTEGER;
    }
    if (fixedCost > remaining) continue; // fixed fields alone exceed the budget: omit this record
    remaining -= fixedCost;
    // Titles are duplicated in citation.title, so both copies count against the budget.
    const hasTitle = typeof record.title === 'string';
    const hasCitationTitle = typeof record.citation?.title === 'string';
    const rawTitle = hasTitle ? normalizeText(record.title) : hasCitationTitle ? normalizeText(record.citation.title) : '';
    const titleCopies = (hasTitle ? 1 : 0) + (hasCitationTitle ? 1 : 0);
    const titleSerialized = serializedLength(rawTitle);
    const titleClipped = titleSerialized * titleCopies > remaining;
    let title = rawTitle;
    if (titleClipped) {
      const estimate = Math.floor((rawTitle.length * remaining) / Math.max(1, titleSerialized * titleCopies));
      title = rawTitle.slice(0, Math.max(0, estimate));
      while (title.length > 0 && serializedLength(title) * titleCopies > remaining) title = title.slice(0, -1);
    }
    remaining -= serializedLength(title) * titleCopies;
    const text = normalizeText(record.text);
    const textSerialized = serializedLength(text);
    // Fair share: when more records follow, clip this text to an equal
    // share of the remaining budget instead of letting the first record
    // fill it entirely and starve later evidence.
    const recordsLeft = sliced.length - index;
    const textBudget = recordsLeft > 1 ? Math.floor(remaining / recordsLeft) : remaining;
    const clipped = textSerialized > textBudget;
    let nextText = text;
    if (clipped) {
      if (textBudget <= 0) nextText = '';
      else {
        const estimate = Math.floor((text.length * textBudget) / Math.max(1, textSerialized));
        // Numbers preservation (PDS09-D/q7): conflicting counts usually sit deep
        // in the text (e.g. GitHub star counts past the nav boilerplate). When
        // clipping, append up to 6 distinct formatted numbers from the dropped
        // tail so a clipped record never silently loses its counts.
        let appendix = '';
        if (textBudget > 120) {
          const seen = new Set();
          for (const m of text.slice(Math.max(0, estimate - 1)).matchAll(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d{4,}\b/g)) {
            if (!seen.has(m[0])) seen.add(m[0]);
            if (seen.size >= 6) break;
          }
          if (seen.size) appendix = ` …[numbers: ${[...seen].join(', ')}]`;
        }
        const sliceBudget = Math.max(0, textBudget - serializedLength(appendix));
        nextText = `${text.slice(0, Math.max(0, estimate - 1 - appendix.length))}${appendix || '…'}`;
        while (nextText.length > 1 && serializedLength(nextText) > textBudget) nextText = `${nextText.slice(0, Math.max(0, nextText.length - 2 - appendix.length))}${appendix || '…'}`;
      }
    }
    const bounded = { ...record, text: nextText };
    if (hasTitle) bounded.title = title;
    if (hasCitationTitle) bounded.citation = { ...record.citation, title };
    result.push(bounded);
    remaining -= serializedLength(nextText);
    truncated ||= clipped || titleClipped;
  }
  return { records: result, truncated, omitted: Math.max(0, records.length - result.length) };
}

// Textual application types only; every other application/* (wasm, protobuf, fonts, archives) is binary.
const TEXTUAL_CONTENT_TYPE = /^(text\/|application\/(json|xml|javascript|ecmascript|x-javascript|x-www-form-urlencoded|graphql|yaml|x-yaml|toml)$|.+\+(json|xml)$)/i;
// Gate-specific strings may appear anywhere; a bare "captcha" needs structure and brevity.
const CHALLENGE_STRONG = /just a moment|checking your browser|cf-challenge|verify you are human|enable javascript and cookies/i;
const CHALLENGE_WEAK = /captcha/i;
const LOGIN_PATTERN = /sign in|log in|login|password|authentication required|continue|username|forgot/i;

function hasBinaryMagic(b) {
  return (b.length >= 5 && b[0] === 0x7b && b[1] === 0x5c && b[2] === 0x72 && b[3] === 0x74 && b[4] === 0x66) // RTF
    || (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) // %PDF
    || (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) // ZIP
    || (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) // PNG
    || (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) // GIF
    || (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) // JPEG
    || (b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b) // gzip
    || (b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0); // OLE document
}

function looksBinary(contentType, bytes) {
  // "openxmlformats" is a binary vendor type, not XML: only +json/+xml suffixes stay textual.
  const essence = (contentType || '').split(';')[0].trim();
  if (essence && !TEXTUAL_CONTENT_TYPE.test(essence)) return true;
  return hasBinaryMagic(bytes);
}

// Structural signals only: a short page is not rejected for being short.
function classifyHtml({ html, text, title }) {
  const hasPasswordField = /<input[^>]+type=["']?password/i.test(html);
  const looksLikeShell = /<script/i.test(html) || /id=["']?(root|app|__next|svelte)/i.test(html);
  if (hasPasswordField && (LOGIN_PATTERN.test(text) || /<form/i.test(html) || text.length < 400)) return 'login-wall';
  if (/\b(log in|sign in)\s+(to\s+)?(read|continue|access|view|download|comment|post|proceed)\b/i.test(text)) return 'login-wall';
  // Identity-provider pages often have no password field: a short form/auth page is still a gate.
  if (text.length < 400 && LOGIN_PATTERN.test(text) && (/<form/i.test(html) || /href=["'][^"']*(login|sign-?in|auth)/i.test(html))) return 'login-wall';
  if (/<form/i.test(html) && /(sign in|log in|authentication required|continue with (google|apple|microsoft|facebook|sso))/i.test(text)) return 'login-wall';
  // A passwordless SSO page: sign-in title plus an auth link gates at any length.
  if (/(login|sign in|log in)/i.test(title) && /(sign in|log in|authentication required)/i.test(text) && /href=["'][^"']*(login|sign-?in|auth)/i.test(html)) return 'login-wall';
  if (/(login|sign in|log in)/i.test(title) && text.length < 400 && /(continue|sign in|log in|login|google|apple|microsoft|sso|oauth|authentication)/i.test(text)) return 'login-wall';
  // Bare SSO pages have no article structure: an auth link plus sign-in wording gates at any length.
  if (!/<(main|article)\b/i.test(html) && /href=["'][^"']*(login|sign-?in|auth)/i.test(html) && /(sign in|log in)/i.test(text)) return 'login-wall';
  // A gate title is decisive on a short page or when the HTML carries challenge markers;
  // the same words in a long essay are not.
  const challengeMarkers = /cf-challenge|challenge-platform|_cf_chl|ray id|turnstile/i.test(html);
  if (/attention required|just a moment|checking your browser|cf-challenge/i.test(title) && (text.length < 600 || challengeMarkers)) return 'challenge';
  if (text.length < 600 && CHALLENGE_STRONG.test(text)) return 'challenge';
  // Two independent challenge signals gate at any length; a single mention in a long essay does not.
  const strongSignals = [/just a moment/i, /checking your browser/i, /cf-challenge/i, /verify you are human/i, /enable javascript and cookies/i].filter((pattern) => pattern.test(text)).length;
  if (strongSignals >= 2) return 'challenge';
  // Imperative challenge phrases gate when prominent (early or repeated); a single late mention in an article does not.
  const imperativeHits = [/verify you are human/i, /enable javascript and cookies/i, /checking your browser/i].filter((pattern) => pattern.test(text)).length;
  const imperativeCount = (text.match(/verify you are human|enable javascript and cookies|checking your browser/gi) || []).length;
  if (imperativeHits >= 1 && (imperativeCount >= 2 || [/verify you are human/i, /enable javascript and cookies/i, /checking your browser/i].some((pattern) => pattern.test(text.slice(0, 300))))) return 'challenge';
  if (text.length < 400 && /(\bcaptcha\b[^.!?\n]{0,30}\b(required|verify|complete|solve)\b|\b(complete|verify|solve)\b[^.!?\n]{0,30}\bcaptcha\b)/i.test(text)) return 'challenge';
  if (CHALLENGE_WEAK.test(text) && text.length < 600 && (/<form/i.test(html) || /id=["']?(root|app|__next|svelte)/i.test(html) || challengeMarkers)) return 'challenge';
  // Challenge markup alone is a gate even without challenge wording in visible text.
  if (/cf-challenge|challenge-platform|_cf_chl|turnstile/i.test(html)) return 'challenge';
  if (/\b(loading|please wait)\b/i.test(text) && text.length < 60 && looksLikeShell) return 'js-shell';
  // htmlText includes the <title>: a shell whose only text is its title has no body content.
  const bodyText = title ? normalizeText(text.replace(title, '')) : text;
  if (looksLikeShell && !bodyText) return 'js-shell';
  if (!text) {
    if (/<script[^>]+src=/i.test(html) || /id=["']?(root|app|__next|svelte)/i.test(html)) return 'js-shell';
    return 'empty';
  }
  return 'content';
}

// Provider-extracted text has no markup left to classify, so gates are detected from
// the title and text shape alone. A gate stops escalation like a gated status.
function assertNotGate(text, title = '') {
  const kind = classifyHtml({ html: '', text, title });
  if (kind === 'challenge') throw errorWithCode('CHALLENGE_PAGE', 'provider returned a challenge page');
  if (kind === 'login-wall') throw errorWithCode('GATED_DESTINATION', 'provider returned an authentication page');
  if (/^\s*access denied\b/i.test(title.trim()) || /^\s*access denied\b/i.test(text.trim())) throw errorWithCode('GATED_DESTINATION', 'provider returned an access-denied page');
  if (text.length < 600 && /(sign in|log in|authentication required)/i.test(title) && LOGIN_PATTERN.test(text)) throw errorWithCode('GATED_DESTINATION', 'provider returned an authentication page');
  if (text.length < 400 && /^(authentication required|sign in|log in|login required|access denied|unauthorized)\b/i.test(text.trim())) throw errorWithCode('GATED_DESTINATION', 'provider returned an authentication page');
  if (text.length < 400 && /\b(log in|sign in)\s+(to\s+)?(continue|access|view|download|proceed|read|comment|post|with|using|via)\b/i.test(text.slice(0, 200))) throw errorWithCode('GATED_DESTINATION', 'provider returned an authentication page');
  if (/(sign in|log in|login)/i.test(title) && /(sign in|log in|authentication required|continue with|oauth|sso)/i.test(text)) throw errorWithCode('GATED_DESTINATION', 'provider returned an authentication page');
  if (text.length < 600 && /(login|sign in|log in|authentication)/i.test(title) && /(authentication required|sign in|log in|login|unauthorized|access denied)/i.test(text)) throw errorWithCode('GATED_DESTINATION', 'provider returned an authentication page');
}

function hasValue(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

// An application error envelope that reports an access decision is a gate, not an outage.
function jsonGate(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (Array.isArray(payload)) return payload.some((entry) => jsonGate(entry));
  const hints = [];
  const collect = (value) => {
    if (typeof value === 'string') hints.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') { collect(value.message); collect(value.error); collect(value.detail); }
  };
  collect(payload.error); collect(payload.errors); collect(payload.message); collect(payload.detail); collect(payload.status);
  const hint = hints.join(' ');
  const statuses = [payload.status, payload.status_code, payload.error?.status, payload.error?.status_code];
  return statuses.some((value) => GATED_STATUSES.has(Number(value))) || /(auth|unauthor|forbidden|login|credential|access denied|permission|too many requests|rate.?limit|quota)/i.test(hint);
}

function jsonError(payload) {
  if (Array.isArray(payload)) return payload.length > 0 && payload.every((entry) => entry && typeof entry === 'object' && (hasValue(entry.error) || hasValue(entry.errors) || entry.status === 'error' || jsonGate(entry)));
  if (!payload || typeof payload !== 'object') return false;
  return hasValue(payload.error) || hasValue(payload.errors) || payload.success === false || payload.ok === false
    || payload.status === 'error' || (typeof payload.status === 'number' && payload.status >= 400)
    || (Number.isFinite(Number(payload.status_code)) && Number(payload.status_code) >= 400);
}

function payloadText(payload) {
  if (typeof payload === 'string') return payload;
  if (!payload || typeof payload !== 'object') return '';
  if (Array.isArray(payload) ? payload.length === 0 : Object.keys(payload).length === 0) return '';
  for (const key of ['text', 'content', 'markdown', 'body']) {
    if (typeof payload[key] === 'string' && payload[key].trim()) return payload[key];
  }
  if (Array.isArray(payload.results) && payload.results.length === 0) return '';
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
function pinnedRequest(url, init, { addresses, timeoutMs, maxBytes, signal, onBytes }) {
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
        if (size > maxBytes) {
          onBytes?.(size);
          res.destroy();
          // A binary document over the size limit is unsupported, not a provider outage.
          const headParts = [];
          let headLength = 0;
          for (const part of [...chunks, chunk]) {
            if (headLength >= 8) break;
            headParts.push(part.subarray(0, 8 - headLength));
            headLength += headParts[headParts.length - 1].length;
          }
          const binary = looksBinary(res.headers['content-type'] || '', Buffer.concat(headParts));
          finish(reject, binary ? errorWithCode('UNSUPPORTED_FORMAT', 'response is a binary document') : errorWithCode('RESPONSE_TOO_LARGE', `response exceeds ${maxBytes} bytes`));
          return;
        }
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

async function request(url, init = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, allowPrivateNetwork = false, lookupImpl = dnsLookup, pinnedAddresses, signal, deadlineAt, onResponseBytes } = {}) {
  if (signal?.aborted) throw errorWithCode('CANCELLED', 'research cancelled');
  if (deadlineAt !== null && deadlineAt !== undefined) {
    const remaining = deadlineAt - performance.now();
    if (remaining <= 0) throw errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted');
    timeoutMs = Math.min(timeoutMs, remaining);
  }
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => controller.abort(errorWithCode('TIMEOUT', 'request timed out')), timeoutMs);
  const deadline = Date.now() + timeoutMs;
  // Addresses validated for an origin are reused across its redirect hops (no TOCTOU re-resolution).
  const addressCache = new Map(pinnedAddresses || []);
  try {
    let current = parseHttpUrl(url);
    let currentInit = { ...init };
    // Trusted provider endpoints may reach private addresses, but only on their own origin.
    const trustedOrigin = allowPrivateNetwork ? current.origin : null;
    const credentialed = Object.keys(init.headers || {}).some((key) => /^(authorization|cookie)$/i.test(key));
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (current.username || current.password) throw errorWithCode('UNSAFE_DESTINATION', 'destination must not embed credentials');
      const trusted = trustedOrigin !== null && current.origin === trustedOrigin;
      let addresses = addressCache.get(current.origin);
      if (!addresses) {
        addresses = await resolveDestination(current, { allowPrivateNetwork: trusted, lookupImpl, timeoutMs: deadline - Date.now(), signal: controller.signal });
        addressCache.set(current.origin, addresses);
      }
      const response = await pinnedRequest(current, currentInit, { addresses, timeoutMs: deadline - Date.now(), maxBytes, signal: controller.signal, onBytes: onResponseBytes });
      if (GATED_STATUSES.has(response.status)) throw errorWithCode('GATED_DESTINATION', `HTTP ${response.status}: destination requires authorization`);
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw errorWithCode('BAD_REDIRECT', `HTTP ${response.status} without a location from ${safeOrigin(current)}`);
        let next;
        try { next = new URL(location, current); } catch { throw errorWithCode('BAD_REDIRECT', `malformed redirect from ${safeOrigin(current)}`); }
        if (next.username || next.password) throw errorWithCode('UNSAFE_DESTINATION', 'destination must not embed credentials');
        if (!/^https?:$/.test(next.protocol)) throw errorWithCode('UNSAFE_DESTINATION', 'redirect must stay on http or https');
        if (current.protocol === 'https:' && next.protocol === 'http:') throw errorWithCode('UNSAFE_DESTINATION', 'redirect would downgrade https to http');
        // A provider endpoint only follows its own origin; never send its credentials or body elsewhere.
        if ((trustedOrigin !== null || credentialed) && next.origin !== current.origin) throw errorWithCode('UNSAFE_DESTINATION', 'credentialed redirect left its origin');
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
      if (onResponseBytes?.(Buffer.byteLength(response.body ?? '', 'utf8')) === false) throw errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted');
      return { response, body: response.body };
    }
    throw errorWithCode('TOO_MANY_REDIRECTS', `too many redirects (more than ${MAX_REDIRECTS}) from ${safeOrigin(url)}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

function providerRecord({ url, provider, title, text, retrievedAt, maxAgeDays, updatedAt = null, requestedUrl = null }) {
  // Every identity field is masked, not only the citation: an empty title falls back to the URL.
  const rawCanonical = canonicalizeUrl(url);
  const canonicalUrl = redactUrl(rawCanonical);
  const displayTitle = redactText(normalizeText(title) || canonicalUrl);
  let redirectProvenance = {};
  try {
    if (requestedUrl && canonicalizeUrl(requestedUrl) !== rawCanonical) redirectProvenance = { requestedUrl: redactUrl(canonicalizeUrl(requestedUrl)) };
  } catch { redirectProvenance = {}; }
  return {
    url: canonicalUrl,
    title: displayTitle,
    text: redactText(normalizeText(text)),
    ...redirectProvenance,
    provider,
    sourceType: classifySource(canonicalUrl),
    retrievedAt,
    freshness: freshness({ updatedAt, maxAgeDays }),
    retrieval: retrievalAge({ retrievedAt }),
    duplicateUrls: [],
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
  if (payload && !Array.isArray(payload) && jsonGate(payload)) throw errorWithCode('GATED_DESTINATION', 'crawl4ai response is gated');
  const candidates = Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [payload];
  // A gated status anywhere in the results is an access decision and wins over failure flags.
  if (candidates.some((entry) => entry && (GATED_STATUSES.has(Number(entry.status_code)) || jsonGate(entry)))) throw errorWithCode('GATED_DESTINATION', 'crawl4ai result is gated');
  if (payload && !Array.isArray(payload) && jsonError(payload)) throw errorWithCode('PROVIDER_FAILED', 'crawl4ai reported an error');
  if (!candidates.length || candidates.every((entry) => !entry)) throw errorWithCode('EMPTY_CONTENT', 'crawl4ai returned no results');
  const wanted = canonicalizeUrl(requestedUrl);
  const matched = candidates.find((entry) => {
    if (!entry || typeof entry.url !== 'string') return false;
    try { return canonicalizeUrl(entry.url) === wanted; } catch { return false; }
  });
  const item = matched;
  if (!item) throw errorWithCode('URL_MISMATCH', 'crawl4ai returned a different source URL');
  if (GATED_STATUSES.has(item.status_code)) throw errorWithCode('GATED_DESTINATION', 'crawl4ai result is gated');
  if (item.success === false) throw errorWithCode('PROVIDER_FAILED', 'crawl4ai reported an unsuccessful result');
  if (jsonGate(item)) throw errorWithCode('GATED_DESTINATION', 'crawl4ai result is gated');
  if (jsonError(item) || (Number.isFinite(Number(item.status_code)) && Number(item.status_code) >= 400)) throw errorWithCode('PROVIDER_FAILED', 'crawl4ai result carries an error');
  const text = markdownText(item.markdown) || markdownText(item)
    || [item.content, item.text].find((value) => typeof value === 'string' && value.trim())
    || (typeof item.html === 'string' ? htmlText(item.html) : '');
  if (typeof item.html === 'string') {
    const kind = classifyHtml({ html: item.html, text, title: item.title || item.metadata?.title || '' });
    if (kind === 'login-wall') throw errorWithCode('GATED_DESTINATION', 'crawl4ai result is an authentication page');
    if (kind === 'challenge') throw errorWithCode('CHALLENGE_PAGE', 'crawl4ai result is a challenge page');
  }
  if (!text.trim()) throw errorWithCode('EMPTY_CONTENT', 'crawl4ai returned no text');
  return { url: item.url, title: item.title || item.metadata?.title || '', text };
}

async function fetchHttp(url, options) {
  const { response, body } = await request(url, { headers: { accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' } }, options);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const finalUrl = response.url || url;
  const updatedAt = response.headers.get('last-modified');
  if (looksBinary(contentType, response.raw || Buffer.alloc(0))) throw errorWithCode('UNSUPPORTED_FORMAT', 'http returned a binary document');
  if (!body.trim()) throw errorWithCode('EMPTY_CONTENT', 'http returned an empty body');
  let jsonPayload;
  let isJson = false;
  if (contentType.includes('json') || /^[\[{]/.test(body.trimStart())) {
    try { jsonPayload = JSON.parse(body); isJson = true; } catch {
      if (contentType.includes('json')) {
        if (hasBinaryMagic(response.raw || Buffer.alloc(0))) throw errorWithCode('UNSUPPORTED_FORMAT', 'http returned a binary document');
        throw errorWithCode('MALFORMED_JSON', 'http returned malformed JSON');
      }
    }
  }
  if (isJson) {
    if (jsonGate(jsonPayload)) throw errorWithCode('GATED_DESTINATION', 'http JSON response is an access gate');
    const entries = Array.isArray(jsonPayload) ? jsonPayload : Array.isArray(jsonPayload?.results) ? jsonPayload.results : [];
    if (entries.some((entry) => jsonGate(entry))) throw errorWithCode('GATED_DESTINATION', 'http JSON response is an access gate');
    if (jsonError(jsonPayload) || entries.some((entry) => jsonError(entry))) throw errorWithCode('PROVIDER_FAILED', 'http JSON response is an application-level error');
    const text = payloadText(jsonPayload);
    if (!text.trim()) throw errorWithCode('EMPTY_CONTENT', 'http JSON response carried no text');
    return providerRecord({ url: finalUrl, provider: 'http', title: jsonPayload?.title || '', text, retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays, updatedAt, requestedUrl: url });
  }
  const title = htmlTitle(body);
  const text = htmlText(body);
  const kind = classifyHtml({ html: body, text, title });
  // An authentication page is an access decision, not an outage: escalate no further.
  if (kind === 'login-wall') throw errorWithCode('GATED_DESTINATION', 'destination returned an authentication page');
  if (kind === 'challenge') throw errorWithCode('CHALLENGE_PAGE', 'destination returned a challenge page');
  if (kind === 'js-shell') throw errorWithCode('JS_SHELL', 'destination returned an empty JavaScript shell');
  if (kind === 'empty') throw errorWithCode('EMPTY_CONTENT', 'http returned no readable text');
  return providerRecord({ url: finalUrl, provider: 'http', title, text, retrievedAt: new Date().toISOString(), maxAgeDays: options.maxAgeDays, updatedAt, requestedUrl: url });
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
  if (GATED_STATUSES.has(payload.status_code)) throw errorWithCode('GATED_DESTINATION', 'playwright result is gated');
  if (jsonGate(payload)) throw errorWithCode('GATED_DESTINATION', 'playwright result is gated');
  if ((Number.isFinite(Number(payload.status_code)) && Number(payload.status_code) >= 400) || payload.error || payload.success === false) throw errorWithCode('PROVIDER_FAILED', 'playwright reported an error');
  const text = typeof payload.text === 'string' ? payload.text : typeof payload.markdown === 'string' ? payload.markdown : '';
  if (typeof payload.html === 'string') {
    const kind = classifyHtml({ html: payload.html, text, title: payload.title || '' });
    if (kind === 'login-wall') throw errorWithCode('GATED_DESTINATION', 'playwright result is an authentication page');
    if (kind === 'challenge') throw errorWithCode('CHALLENGE_PAGE', 'playwright result is a challenge page');
  }
  if (!text.trim()) throw errorWithCode('EMPTY_CONTENT', 'playwright returned no text');
  assertNotGate(text, payload.title || '');
  let sourceMatches = false;
  try { sourceMatches = typeof payload.url === 'string' && payload.url.trim() !== '' && canonicalizeUrl(payload.url) === canonicalizeUrl(url); } catch { sourceMatches = false; }
  if (!sourceMatches) throw errorWithCode('URL_MISMATCH', 'playwright returned no matching source URL');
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
    signal: overrides.signal ?? null,
    deadlineAt: overrides.deadlineAt ?? null,
    maxAttemptsRemaining: overrides.maxAttemptsRemaining,
    onResponseBytes: overrides.budget ? (count) => { overrides.budget.recordResponseBytes(count); return overrides.budget.responseBytes < overrides.budget.maxResponseBytes; } : overrides.onResponseBytes,
    budget: overrides.budget ?? null,
  };
  if (options.signal?.aborted) {
    const error = errorWithCode('CANCELLED', 'research cancelled');
    error.attempts = [{ provider: 'http', code: 'CANCELLED', error: safeFailureDescription(error) }];
    throw error;
  }
  if (options.deadlineAt !== null && performance.now() >= options.deadlineAt) {
    const error = errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted');
    error.attempts = [{ provider: 'http', code: 'BUDGET_EXHAUSTED', error: safeFailureDescription(error) }];
    throw error;
  }
  if (options.deadlineAt !== null) options.timeoutMs = Math.min(options.timeoutMs, Math.max(1, options.deadlineAt - performance.now()));
  const startedAt = Date.now();
  let pinnedAddresses;
  try {
    const parsed = parseHttpUrl(url);
    if (parsed.username || parsed.password) throw errorWithCode('UNSAFE_DESTINATION', 'destination must not embed credentials');
    // A collect() batch pins one validated answer per origin for the whole batch.
    const batchCache = overrides.pinnedAddressCache instanceof Map ? overrides.pinnedAddressCache : null;
    let addresses = batchCache?.get(parsed.origin);
    if (!addresses) {
      addresses = await resolveDestination(parsed, { allowPrivateNetwork: options.allowPrivateNetwork, lookupImpl: options.lookupImpl, timeoutMs: options.timeoutMs, signal: options.signal });
      batchCache?.set(parsed.origin, addresses);
    }
    pinnedAddresses = new Map([[parsed.origin, addresses]]);
  } catch (error) {
    const budgetCode = options.signal?.aborted ? 'CANCELLED' : (options.deadlineAt !== null && options.deadlineAt - performance.now() <= 5 ? 'BUDGET_EXHAUSTED' : null);
    if (budgetCode) error.code = budgetCode;
    error.attempts = [{ provider: 'http', code: error.code || 'INVALID_DESTINATION', error: safeFailureDescription(error) }];
    throw error;
  }
  // The per-request deadline covers validation DNS plus the http body reads.
  const httpOptions = { ...options, timeoutMs: Math.max(1, options.timeoutMs - (Date.now() - startedAt)), pinnedAddresses };
  const attempts = [];
  let attemptsStarted = 0;
  let stopped = null;
  for (const [provider, fn] of [['http', fetchHttp], ['crawl4ai', fetchCrawl4ai], ['playwright', fetchPlaywright]]) {
    if (typeof options.maxAttemptsRemaining === 'number' && attemptsStarted >= options.maxAttemptsRemaining) break;
    if (options.signal?.aborted) { const error = errorWithCode('CANCELLED', 'research cancelled'); attempts.push({ provider, code: 'CANCELLED', error: safeFailureDescription(error) }); stopped = error; break; }
    if (options.deadlineAt !== null && performance.now() >= options.deadlineAt) { const error = errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted'); attempts.push({ provider, code: 'BUDGET_EXHAUSTED', error: safeFailureDescription(error) }); stopped = error; break; }
    if (options.budget?.exhausted()) { const error = errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted'); attempts.push({ provider, code: 'BUDGET_EXHAUSTED', error: safeFailureDescription(error) }); stopped = error; break; }
    attemptsStarted += 1;
    try {
      const baseOptions = provider === 'http' ? httpOptions : options;
      const attemptOptions = options.deadlineAt !== null ? { ...baseOptions, timeoutMs: Math.min(baseOptions.timeoutMs, Math.max(1, options.deadlineAt - performance.now())) } : baseOptions;
      const record = await fn(url, attemptOptions);
      if (options.deadlineAt !== null && performance.now() >= options.deadlineAt) throw errorWithCode('BUDGET_EXHAUSTED', 'research budget exhausted');
      if (!record.text) throw errorWithCode('EMPTY_CONTENT', `${provider} returned no text`);
      assertNotGate(record.text, record.title);
      return { record, attempts };
    } catch (error) {
      const budgetCode = error.code === 'BUDGET_EXHAUSTED' ? 'BUDGET_EXHAUSTED' : options.signal?.aborted ? 'CANCELLED' : (options.deadlineAt !== null && options.deadlineAt - performance.now() <= 5 ? 'BUDGET_EXHAUSTED' : null);
      const effective = budgetCode ? errorWithCode(budgetCode, budgetCode === 'CANCELLED' ? 'research cancelled' : 'research budget exhausted') : error;
      attempts.push({ provider, code: effective.code || 'PROVIDER_FAILED', error: safeFailureDescription(effective) });
      if (budgetCode) { stopped = effective; break; }
      if (STOP_CODES.has(error.code)) { stopped = error; break; }
      if (provider === 'http') {
        let pathname = '';
        try { pathname = new URL(url).pathname; } catch { pathname = ''; }
        if (/\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|epub|rtf|zip|tar|gz|bz2|xz|7z|rar|exe|dmg|iso|bin)$/i.test(pathname)) { stopped = errorWithCode('UNSUPPORTED_FORMAT', 'binary document is not escalated to browser providers'); break; }
      }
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
  const budget = options.budget ?? createBudget(options);
  const maxAttempts = budget.maxAttempts;
  const maxUrls = Number.isSafeInteger(options.maxUrls) && options.maxUrls >= 0 ? options.maxUrls : urls.length;
  // Bounded worker pool (#10): default 1 = sequential, contract-identical.
  // Outcomes are stored by input index so records/failures order never depends
  // on completion order. Attempts accounting is updated synchronously on settle;
  // in-flight calls may cumulatively overshoot maxAttempts by at most
  // concurrency-1 (each call still gates itself by maxAttemptsRemaining).
  const concurrency = Number.isSafeInteger(options.concurrency) ? Math.min(16, Math.max(1, options.concurrency)) : 1;
  const outcomes = new Array(urls.length);
  const pinnedAddressCache = new Map();
  let attemptsUsed = budget.attemptsUsed;
  let processed = 0;
  let nextIndex = 0;
  let stopReason = null;
  const worker = async () => {
    for (;;) {
      if (nextIndex >= urls.length) return;
      if (budget.cancelled()) { stopReason ??= 'cancelled'; return; }
      if (stopReason) return;
      if (processed >= maxUrls || attemptsUsed >= maxAttempts || budget.exhausted()) { stopReason ??= 'budget_exhausted'; return; }
      const index = nextIndex++;
      processed += 1;
      const url = urls[index];
      try {
        const { record, attempts } = await fetchResearch(url, { ...options, budget, pinnedAddressCache, deadlineAt: budget.deadlineAt, signal: budget.signal, maxAttemptsRemaining: maxAttempts - attemptsUsed });
        // attempts[] holds only failed attempts; the answering provider counts too.
        attemptsUsed += attempts.length + 1;
        budget.attemptsUsed = attemptsUsed;
        // A later provider answering does not erase the failed attempts before it.
        outcomes[index] = { record: { ...record, attempts } };
      } catch (error) {
        attemptsUsed += error.attempts?.length || 0;
        budget.attemptsUsed = attemptsUsed;
        outcomes[index] = { failure: { url: safeOrigin(url), code: error.code || 'FETCH_FAILED', attempts: error.attempts || [] } };
        if (error.code === 'CANCELLED') stopReason ??= 'cancelled';
        else if (error.code === 'BUDGET_EXHAUSTED' || attemptsUsed >= maxAttempts) stopReason ??= 'budget_exhausted';
        if (stopReason) return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, urls.length)) }, () => worker()));
  const records = outcomes.filter((o) => o?.record).map((o) => o.record);
  const failures = outcomes.filter((o) => o?.failure).map((o) => o.failure);
  const skipped = urls.length - processed;
  const deduped = rankRecords(deduplicate(records), options.query);
  // Operational status is decided before presentation truncation can drop every diagnostic.
  let status;
  if (stopReason === 'cancelled' || budget.cancelled()) status = 'cancelled';
  else if (stopReason === 'budget_exhausted') status = 'budget_exhausted';
  else if (!deduped.length && failures.length) status = 'failed';
  else if (!deduped.length && skipped) status = 'budget_exhausted';
  else if (failures.length || skipped) status = 'partial';
  else status = 'complete';
  let code = status === 'cancelled' ? 'CANCELLED' : status === 'budget_exhausted' ? 'BUDGET_EXHAUSTED' : status === 'failed' ? (failures[0]?.code || 'PROVIDER_UNAVAILABLE') : null;
  if (options.statusOverride) { status = options.statusOverride.status; code = options.statusOverride.code ?? code; }
  const maxChars = Math.max(0, Number(options.maxChars ?? 12_000) || 0);
  // One authoritative final serialization budget (R07-03): discovery metadata,
  // when present, is part of the envelope from the start and is trimmed by the
  // same final loop, with omittedCandidates accounting.
  const discoverySource = options.discovery ?? null;
  const minimalDiscovery = discoverySource ? {
    ...discoverySource,
    candidates: [],
    backends: [],
    attempts: Array.isArray(discoverySource.attempts) ? discoverySource.attempts.slice(0, 1) : [],
    omittedCandidates: (discoverySource.omittedCandidates ?? 0) + (discoverySource.candidates?.length ?? 0),
  } : null;
  // Sufficiency (PDS09-D): derived verdict from operational signals only.
  // 'sufficient' requires a complete run with records and nothing omitted;
  // any dropped/truncated evidence downgrades to 'partial' with reasons.
  const sufficiencyReasons = [];
  if (!deduped.length) sufficiencyReasons.push('none');
  if (failures.length) sufficiencyReasons.push('failures');
  if (skipped) sufficiencyReasons.push('skipped');
  const decideSufficiency = (emitted, omittedRecords, truncatedFlag) => {
    if (!sufficiencyAffordable) return null;
    if (!emitted) return { verdict: 'insufficient', reasons: [...new Set([...sufficiencyReasons, ...(omittedRecords ? ['omitted'] : []), 'no-records'])] };
    const reasons = [...sufficiencyReasons];
    if (omittedRecords) reasons.push('omitted');
    if (truncatedFlag) reasons.push('truncated');
    return reasons.length ? { verdict: 'partial', reasons } : { verdict: 'sufficient', reasons: [] };
  };
  const base = { records: [], failures: [], truncated: false, omitted: 0, omittedRecords: 0, omittedFailures: 0, skipped, status, code, ...(minimalDiscovery ? { discovery: minimalDiscovery } : {}) };
  // Sufficiency occupies real budget: reserve its worst-case form in the
  // allowance (post-loop assignment only shrinks). Omitted entirely when the
  // minimal envelope leaves no room — tiny budgets stay byte-identical to pre-D.
  const sufficiencyWorst = { verdict: 'insufficient', reasons: [...new Set([...sufficiencyReasons, 'omitted', 'truncated', 'no-records'])] };
  const sufficiencyBytes = serializedBytes(sufficiencyWorst) + 8;
  const sufficiencyAffordable = serializedBytes(base) + sufficiencyBytes <= maxChars;
  // Soft floor: below the minimal envelope no valid JSON can satisfy the budget; counts stay accurate.
  if (serializedBytes(base) > maxChars) {
    return { ...base, ...(sufficiencyAffordable ? { sufficiency: decideSufficiency(0, deduped.length, true) } : {}), truncated: deduped.length + failures.length + skipped > 0 || (minimalDiscovery?.omittedCandidates ?? 0) > 0, omitted: deduped.length + failures.length, omittedRecords: deduped.length, omittedFailures: failures.length };
  }
  // failures[] and envelope metadata share the output budget with records: reserve room first.
  // The budget measures the emitted indented JSON in UTF-8 bytes (see budget.mjs).
  const failuresBytes = failures.reduce((sum, failure) => sum + serializedBytes(failure) + 2, 0);
  const discoveryBytes = discoverySource ? Math.max(0, serializedBytes(discoverySource) - serializedBytes(minimalDiscovery)) : 0;
  // /0.7 (not /0.8 like the record allowance): sufficiency sits in the indented
  // envelope where compact->indented inflation runs ~1.3x on this record shape;
  // measured push-check overflow was 14B at /0.8 on a 2000B budget.
  const recordAllowance = Math.max(0, maxChars - serializedBytes(base) - failuresBytes - discoveryBytes - (sufficiencyAffordable ? Math.ceil(sufficiencyBytes / 0.7) : 0));
  const bounded = boundContext(deduped, { ...options, maxChars: Math.floor(recordAllowance * 0.8) });
  const result = { records: bounded.records, failures: [], truncated: bounded.truncated, omitted: 0, omittedRecords: 0, omittedFailures: 0, skipped, status, code, ...(sufficiencyAffordable ? { sufficiency: decideSufficiency(bounded.records.length, bounded.omitted, bounded.truncated) } : {}), ...(discoverySource ? { discovery: structuredClone(discoverySource) } : {}) };
  for (const failure of failures) {
    result.failures.push(failure);
    if (serializedBytes(result) > maxChars) result.failures.pop();
  }
  for (;;) {
    result.omittedRecords = deduped.length - result.records.length;
    result.omittedFailures = failures.length - result.failures.length;
    result.omitted = result.omittedRecords + result.omittedFailures;
    result.truncated = bounded.truncated || result.omitted > 0 || skipped > 0 || (result.discovery?.omittedCandidates ?? 0) > 0;
    if (serializedBytes(result) <= maxChars) break;
    if (result.discovery?.candidates?.length) { result.discovery.candidates.pop(); result.discovery.omittedCandidates = (result.discovery.omittedCandidates ?? 0) + 1; }
    else if (result.discovery?.backends?.length) result.discovery.backends.pop();
    else if (result.discovery?.attempts?.length > 1) result.discovery.attempts.pop();
    else if (result.failures.length) result.failures.pop();
    else if (result.records.length) result.records.pop();
    else break; // minimal-envelope soft floor
  }
  if (sufficiencyAffordable) result.sufficiency = decideSufficiency(result.records.length, result.omittedRecords, result.truncated);
  return result;
}

// PDS-06 minimal query path: discover candidates, then retrieve them under the
// same budget object (shared deadline/signal). Candidates are not evidence.
export async function searchQuery(query, options = {}) {
  const budget = createBudget(options);
  const maxCandidates = Number.isSafeInteger(options.maxCandidates) && options.maxCandidates >= 0 ? Math.min(options.maxCandidates, 20) : 10;
  const policy = options.policy ?? { allowHostedKeyless: resolveAllowHostedKeyless(options.allowHostedKeyless === true) };
  const found = await discover(query, { ...options, budget, maxCandidates, policy });
  const candidates = found.candidates.slice(0, maxCandidates);
  // Published candidates are redacted like record URLs; retrieval uses the originals.
  const published = candidates.map((candidate) => ({ ...candidate, url: redactUrl(candidate.url) }));
  const omittedCandidates = Math.max(0, (found.offered ?? candidates.length) - candidates.length);
  const discovery = { provider: found.provider, status: found.status, code: found.code, attempts: found.attempts, backends: found.backends, dropped: found.dropped, duplicates: found.duplicates ?? 0, omittedCandidates, candidates: published };
  if (!candidates.length) {
    const status = found.status === 'cancelled' || found.status === 'budget_exhausted' ? found.status : 'failed';
    return collect([], { ...options, budget, deadlineAt: budget.deadlineAt, signal: budget.signal, discovery, statusOverride: { status, code: found.code || 'NO_SEARCH_PROVIDER' } });
  }
  return collect(candidates.map((candidate) => candidate.url), { ...options, budget, deadlineAt: budget.deadlineAt, signal: budget.signal, discovery });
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
  let args = argv;
  if (argv[0] === 'search') { options.query = argv[1]; args = argv.slice(2); }
  else if (argv[0] === 'read') { if (argv[1] !== undefined) urls.push(argv[1]); args = argv.slice(2); }
  else if (['status', 'providers', 'doctor', 'benchmark'].includes(argv[0])) { options.command = argv[0]; args = argv.slice(1); }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--url') urls.push(args[++i]);
    else if (arg === '--query') options.query = args[++i];
    else if (arg === '--max-candidates') options.maxCandidates = boundedInt(args[++i], '--max-candidates');
    else if (arg === '--allow-hosted-keyless') options.allowHostedKeyless = true;
    else if (arg === '--max-results') options.maxResults = boundedInt(args[++i], '--max-results');
    else if (arg === '--max-chars') options.maxChars = boundedInt(args[++i], '--max-chars');
    else if (arg === '--max-age-days') options.maxAgeDays = boundedInt(args[++i], '--max-age-days');
    else if (arg === '--deadline-ms') options.deadlineMs = boundedInt(args[++i], '--deadline-ms');
    else if (arg === '--max-urls') options.maxUrls = boundedInt(args[++i], '--max-urls');
    else if (arg === '--max-attempts') options.maxAttempts = boundedInt(args[++i], '--max-attempts');
    else if (arg === '--corpus') options.corpus = args[++i];
    else if (arg === '--limit') options.limit = boundedInt(args[++i], '--limit');
    else if (arg === '--json') options.json = true;
    else if (arg === '--help') options.help = true;
    else throw new Error('unknown option');
  }
  if (!options.command && !options.help && !urls.length && (options.query === undefined || (typeof options.query === 'string' && !options.query.trim()))) throw new Error('usage: search.mjs search <query> [--json] | read <url> [--json] | status|providers|doctor [--json] | benchmark [--corpus <path>] [--limit <n>] [--json] | --url <http(s)://...> [--url <...>] [--json] | --query <text> [--json]');
  if (options.query !== undefined && urls.length) throw new Error('usage: --query and --url are mutually exclusive');
  return { urls, options };
}

function safeRedact(url) {
  try { return redactUrl(url); } catch { return '<invalid-endpoint>'; }
}

function providerRows(options) {
  const policy = { allowHostedKeyless: resolveAllowHostedKeyless(options.allowHostedKeyless === true) };
  return PROVIDER_REGISTRY.map((provider) => ({
    id: provider.id,
    hosting: provider.hosting,
    paid: provider.paid,
    hostedKeylessBackends: Boolean(provider.hostedKeylessBackends),
    endpoint: safeRedact(provider.endpointOf({})),
    ...providerStatus(policy, {}, provider),
  }));
}

function printOperatorResult(result, options, textLines) {
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else for (const line of textLines) console.log(line);
}

async function runDoctor(options) {
  const rows = [];
  for (const row of providerRows(options)) {
    if (!row.available) { rows.push({ ...row, probed: false }); continue; }
    let reachable = false;
    let functional = false;
    try {
      const endpoint = PROVIDER_REGISTRY.find((p) => p.id === row.id)?.endpointOf({}) ?? row.endpoint;
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        signal: AbortSignal.timeout(5000),
      });
      reachable = true;
      let text = '';
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let bytes = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes <= 65_536) text += decoder.decode(value, { stream: true });
          if (bytes > 65_536) { await reader.cancel().catch(() => {}); break; }
        }
      } else {
        text = (await response.text()).slice(0, 65_536);
      }
      functional = response.status === 200 && text.includes('"tools"');
    } catch { /* bounded probe failed: reachable/functional stay false */ }
    rows.push({ ...row, reachable, functional, probed: true });
  }
  return rows;
}

function parseCorpus(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^\|\s*(\d+)\s*\|([^|]+)\|([^|]+)\|/);
    if (!match) continue;
    const spans = [...match[3].matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((s) => !s.startsWith('-'));
    const query = spans.sort((a, b) => b.length - a.length)[0] ?? match[3].trim();
    rows.push({ n: Number(match[1]), kind: match[2].trim(), query });
  }
  return rows;
}

async function runBenchmark(options) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const corpusPath = options.corpus ?? join(root, 'docs', 'benchmark-corpus.md');
  const rows = parseCorpus(readFileSync(corpusPath, 'utf8'));
  const selected = options.limit ? rows.slice(0, options.limit) : rows;
  const results = [];
  for (const row of selected) {
    const unavailable = /unavailable/i.test(row.kind);
    const cancellation = /cancellation/i.test(row.kind);
    const startedAt = performance.now();
    let bundle = null;
    let thrown = null;
    try {
      bundle = await searchQuery(row.query, {
        ...options,
        // Pinning via policy: the env opt-in must not re-enable hosted keyless for the unavailable row.
        ...(unavailable ? { policy: { allowHostedKeyless: false } } : {}),
        deadlineMs: cancellation ? 50 : options.deadlineMs,
      });
    } catch (error) { thrown = error; }
    const elapsedMs = Math.round(performance.now() - startedAt);
    const status = bundle?.status ?? 'failed';
    const code = bundle?.code ?? thrown?.code ?? null;
    const records = bundle?.records?.length ?? 0;
    let success;
    if (unavailable) success = status === 'failed' && code === 'NO_SEARCH_PROVIDER';
    else if (cancellation) success = elapsedMs < 5000 && (code === 'BUDGET_EXHAUSTED' || status === 'cancelled' || status === 'budget_exhausted');
    else success = (status === 'complete' || status === 'partial') && records >= 1;
    results.push({
      n: row.n, kind: row.kind, query: row.query, success,
      status, code, records, elapsedMs,
      outputBytes: bundle ? serializedBytes(bundle) : 0,
      duplicates: bundle?.discovery?.duplicates ?? null,
      attempts: bundle?.details?.budget?.attemptsUsed ?? null,
    });
  }
  return { corpus: corpusPath, total: results.length, passed: results.filter((r) => r.success).length, results };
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
    if (options.command === 'status') {
      const providers = providerRows(options).map(({ provider, state, configured, allowed, reachable, functional }) => ({ provider, state, configured, allowed, reachable, functional }));
      const status = providers.some((p) => p.state === 'configured') ? 'configured' : 'discovery_unconfigured';
      printOperatorResult({ status, providers }, options, [`[status] ${status}`, ...providers.map((p) => `[provider] ${p.provider} state=${p.state} configured=${p.configured} allowed=${p.allowed} reachable=${p.reachable} functional=${p.functional}`)]);
      process.exit(0);
    }
    if (options.command === 'providers') {
      const providers = providerRows(options);
      printOperatorResult({ providers }, options, providers.map((p) => `[provider] ${p.id} hosting=${p.hosting} paid=${p.paid} state=${p.state} endpoint=${p.endpoint} reason=${p.reason ?? ''}`));
      process.exit(0);
    }
    if (options.command === 'doctor') {
      const providers = await runDoctor(options);
      const healthy = providers.some((p) => p.functional);
      printOperatorResult({ providers }, options, providers.map((p) => `[doctor] ${p.id} state=${p.state} probed=${p.probed} reachable=${p.reachable} functional=${p.functional}`));
      process.exitCode = providers.length && providers.every((p) => p.state !== 'configured' || p.functional) ? 0 : 1;
      process.exit(process.exitCode);
    }
    if (options.command === 'benchmark') {
      const report = await runBenchmark(options);
      printOperatorResult(report, options, [`[benchmark] ${report.passed}/${report.total} expectations met`, ...report.results.map((r) => `[benchmark] #${r.n} ${r.success ? 'PASS' : 'FAIL'} status=${r.status} code=${r.code ?? 'none'} records=${r.records} elapsedMs=${r.elapsedMs} outputBytes=${r.outputBytes}`)]);
      process.exit(report.total > 0 && report.passed === report.total ? 0 : 1);
    }
    const result = options.query !== undefined ? await searchQuery(options.query, options) : await collect(urls, options);
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const record of result.records) console.log(`[${record.provider}] ${record.title}\n${record.citation.url}\n${record.text}\n`);
      if (result.discovery) console.log(`[discovery] ${result.discovery.provider} ${result.discovery.status} candidates=${result.discovery.candidates.length} dropped=${result.discovery.dropped}`);
      console.log(`[status] ${result.status} omitted=${result.omitted} omittedRecords=${result.omittedRecords} omittedFailures=${result.omittedFailures} skipped=${result.skipped} truncated=${result.truncated} code=${result.code}`);
    }
    if (result.status !== 'complete' && result.status !== 'partial') {
      const error = { GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination', CHALLENGE_PAGE: 'challenge_page', UNSUPPORTED_FORMAT: 'unsupported_format' }[result.code] || 'provider_unavailable';
      if (!options.json) console.error(JSON.stringify({ error, failures: result.failures }, null, 2));
      else console.error(JSON.stringify({ error, failures: result.failures }));
      process.exitCode = 1;
    }
  } catch (error) {
    const named = { PROVIDER_UNAVAILABLE: 'provider_unavailable', GATED_DESTINATION: 'gated_destination', UNSAFE_DESTINATION: 'unsafe_destination', CHALLENGE_PAGE: 'challenge_page', UNSUPPORTED_FORMAT: 'unsupported_format', INVALID_DESTINATION: 'invalid_request' };
    const message = error.code ? safeFailureDescription(error) : error.message.startsWith('usage:') ? error.message : 'invalid request';
    const output = { error: named[error.code] || 'invalid_request', message };
    if (error.attempts) output.attempts = error.attempts;
    console.error(JSON.stringify(output));
    process.exitCode = 1;
  }
}
