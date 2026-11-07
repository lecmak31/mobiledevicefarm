import { normalizeOpenUrl } from '@mdf/shared';

/**
 * Server-side check for "Open URL" — the same normalization as the UI, so a
 * hand-made request can't send a javascript:/file: URL or a malformed one.
 */
export function checkOpenUrl(input: unknown):
  | { ok: true; url: string }
  | { ok: false; body: { error: string; code: string; params?: Record<string, string> } } {
  const result = normalizeOpenUrl(input);
  if (result.ok) return result;
  if (result.reason === 'blocked_scheme') {
    return { ok: false, body: { error: 'This kind of address cannot be opened on the phone', code: 'url_scheme_blocked' } };
  }
  return { ok: false, body: { error: 'Not a valid address', code: 'invalid_url', params: { reason: result.reason } } };
}
