/**
 * "Open URL in browser" — one normalization for the UI and the server.
 *
 * The field used to prepend https:// to anything not starting with "http" (breaking
 * app deep links like myapp://screen and leaving "httpbin.org" schemeless), and the
 * iOS field used the browser's own type="url" check, which rejected "example.com".
 */

export type OpenUrlRejection = 'empty' | 'invalid' | 'blocked_scheme';
export type OpenUrlResult = { ok: true; url: string } | { ok: false; reason: OpenUrlRejection };

/** Schemes that run code or read local files instead of opening a page or an app. */
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:']);
const MAX_LENGTH = 2048;

export function normalizeOpenUrl(input: unknown): OpenUrlResult {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return { ok: false, reason: 'empty' };
  // A space or control character inside means a typo or a paste of two things.
  if (/[\s\u0000-\u001f\u007f]/.test(raw) || raw.length > MAX_LENGTH) return { ok: false, reason: 'invalid' };

  // "localhost:8080" and "example.com:443/x" match the scheme pattern but are host:port.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^:/?#]+:\d+(?:[/?#]|$)/.test(raw);
  const url = hasScheme ? raw : `https://${raw}`;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (BLOCKED_SCHEMES.has(parsed.protocol.toLowerCase())) return { ok: false, reason: 'blocked_scheme' };
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, url };
}
