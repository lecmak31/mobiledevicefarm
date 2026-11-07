import { describe, it, expect } from 'vitest';
import { normalizeOpenUrl } from '../src/open-url.js';

describe('Otwieranie adresu na telefonie — normalizacja', () => {
  it.each([
    ['example.com', 'https://example.com'],
    ['  example.com/path?q=1  ', 'https://example.com/path?q=1'],
    ['httpbin.org', 'https://httpbin.org'],
    ['localhost:8080', 'https://localhost:8080'],
    ['192.168.1.10:3000/login', 'https://192.168.1.10:3000/login'],
    ['http://intranet.local/app', 'http://intranet.local/app'],
    ['HTTPS://Example.com', 'HTTPS://Example.com'],
    ["https://x.pl/?q=it's&a=1", "https://x.pl/?q=it's&a=1"],
    // App deep links and store links must survive untouched.
    ['myapp://screen/42', 'myapp://screen/42'],
    ['market://details?id=com.example', 'market://details?id=com.example'],
    ['tel:+48123456789', 'tel:+48123456789'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeOpenUrl(input)).toEqual({ ok: true, url: expected });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    [undefined, 'empty'],
    ['example .com', 'invalid'],
    ['https://exa mple.com', 'invalid'],
    ['https://', 'invalid'],
    ['line\nbreak.com', 'invalid'],
    ['x'.repeat(2100), 'invalid'],
    ['javascript:alert(1)', 'blocked_scheme'],
    ['JavaScript:alert(1)', 'blocked_scheme'],
    ['data:text/html,<b>x</b>', 'blocked_scheme'],
    ['file:///etc/passwd', 'blocked_scheme'],
  ])('odrzuca %j (%s)', (input, reason) => {
    expect(normalizeOpenUrl(input)).toEqual({ ok: false, reason });
  });
});
