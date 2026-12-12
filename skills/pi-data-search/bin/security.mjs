// Credential redaction shared by retrieval output (search.mjs) and published
// discovery candidates (discovery.mjs). Values of sensitive parameters are
// masked; parameter names stay visible.

//NOTE: pattern-based by design; non-canonical credential spellings can remain.
export const SENSITIVE_PARAMS = new Set(['access_token', 'token', 'api_key', 'apikey', 'api-key', 'api_token', 'x-api-key', 'key', 'access-key', 'access_key', 'secret', 'client_secret', 'password', 'passwd', 'auth', 'authorization', 'session', 'sessionid', 'sig', 'signature', 'id_token', 'refresh_token', 'code', 'auth_code', 'access_code', 'session_token']);

export function redactUrl(value) {
  const url = new URL(value);
  url.username = '';
  url.password = '';
  for (const key of [...new Set(url.searchParams.keys())]) {
    const lower = key.toLowerCase();
    const signed = lower.endsWith('signature') || lower.endsWith('-token') || lower.endsWith('_token') || lower.includes('credential');
    if (!SENSITIVE_PARAMS.has(lower) && !signed) continue;
    const count = url.searchParams.getAll(key).length;
    url.searchParams.delete(key);
    for (let index = 0; index < count; index++) url.searchParams.append(key, '<redacted>');
  }
  return url.toString();
}

// Provider titles and candidate titles are free text: mask credential
// parameters in any URL they embed, plus bearer tokens, key assignments,
// encoded parameters and quoted JSON credential fields.
export function redactText(value) {
  const urlsMasked = value.replace(/https?:\/\/[^\s"'<>]+/gi, (candidate) => { try { return redactUrl(candidate); } catch { return candidate.replace(/:\/\/[^/\s"'<>]*@/, '://'); } });
  return urlsMasked
    .replace(/("(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|refresh_token|id_token|client[_-]?secret|secret|password|passwd)"\s*:\s*")[^"]*(")/gi, '$1<redacted>$2')
    .replace(/((?:authorization)\s*:\s*(?:bearer|basic)\s+)\S+/gi, '$1<redacted>')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+={0,2}/g, '$1 <redacted>')
    .replace(/((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|client[_-]?secret|secret|password|passwd|pwd)\s*[:=]\s*)[^\s"'<>]+/gi, '$1<redacted>')
    .replace(/(%3F|%26)([A-Za-z0-9_-]+%3D)[^&\s"'<>%]+/gi, (match, prefix, name) => { let key; try { key = decodeURIComponent(name.slice(0, -3)).toLowerCase(); } catch { return match; } return SENSITIVE_PARAMS.has(key) ? `${prefix}${name}<redacted>` : match; })
    .replace(/([?&][A-Za-z0-9_-]*=)[^&\s"'<>]+/g, (match, prefix) => SENSITIVE_PARAMS.has(prefix.slice(1, -1).toLowerCase()) ? `${prefix}<redacted>` : match);
}
