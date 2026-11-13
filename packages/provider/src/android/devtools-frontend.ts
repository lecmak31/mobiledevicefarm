import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Serves the Chrome DevTools frontend from the phone's stream port, at
 * `/devtools-ui/@<revision>/…`, proxied (and cached) from Google's per-revision
 * builds — the same files chrome://inspect loads for a remote device.
 *
 * Why not open Google's copy directly: its CSP allows WebSockets only to 'self'
 * and ws://127.0.0.1, so it can't reach the farm; and an https page can't open a
 * plain ws:// anyway. Served from the stream port, the frontend's socket to
 * `/devtools/<ticket>` on that same port is 'self' — over http or https alike.
 */

const UPSTREAM = 'https://chrome-devtools-frontend.appspot.com/serve_rev';
const PREFIX = '/devtools-ui/';

interface Cached {
  status: number;
  type: string;
  body: Buffer;
}

/** Per-revision files never change, so cache them; the cap bounds memory (one build ≈ 30 MB). */
const CACHE_MAX_BYTES = 120 * 1024 * 1024;
const cache = new Map<string, Cached>();
let cacheBytes = 0;

function remember(key: string, entry: Cached): void {
  if (entry.body.length > CACHE_MAX_BYTES / 4) return;
  while (cacheBytes + entry.body.length > CACHE_MAX_BYTES && cache.size) {
    const [oldest, old] = cache.entries().next().value as [string, Cached];
    cache.delete(oldest);
    cacheBytes -= old.body.length;
  }
  cache.set(key, entry);
  cacheBytes += entry.body.length;
}

/**
 * Over plain http (a farm without TLS) the page isn't a secure context, so the
 * browser hides `crypto.randomUUID` — and the frontend calls it for every frame
 * and script, breaking the Elements and Sources panels. `getRandomValues` stays
 * available, so a v4 UUID from it is equivalent. Served as a file (the frontend's
 * CSP allows only same-origin scripts, no inline ones).
 */
const POLYFILL = `if (self.crypto && !crypto.randomUUID) {
  crypto.randomUUID = function () {
    var b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };
}
`;
const POLYFILL_FILE = 'mdf-polyfill.js';

/** Load the polyfill before the frontend's own module script. */
export function injectPolyfill(html: string): string {
  return html.replace('<script type="module"', `<script src="./${POLYFILL_FILE}"></script>\n<script type="module"`);
}

/** `@<hex revision>/<relative path>` → the upstream URL, or null when malformed. */
export function upstreamUrlFor(pathname: string): string | null {
  if (!pathname.startsWith(PREFIX)) return null;
  const m = /^@([0-9a-f]{7,40})\/([A-Za-z0-9_\-./]+)$/.exec(pathname.slice(PREFIX.length));
  if (!m) return null;
  const rest = m[2];
  if (rest.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) return null;
  return `${UPSTREAM}/@${m[1]}/${rest}`;
}

/**
 * Handle an HTTP request on the stream port. Returns false when the path isn't
 * ours (the caller answers 404). Only GET of the fixed upstream — not an open proxy.
 */
export async function serveDevtoolsFrontend(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (!pathname.startsWith(PREFIX)) return false;
  if (req.method === 'GET' && /^\/devtools-ui\/@[0-9a-f]{7,40}\/mdf-polyfill\.js$/.test(pathname)) {
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' }).end(POLYFILL);
    return true;
  }
  const upstream = upstreamUrlFor(pathname);
  if (req.method !== 'GET' || !upstream) {
    res.writeHead(404).end();
    return true;
  }
  let entry = cache.get(upstream);
  if (!entry) {
    try {
      const r = await fetch(upstream, { signal: AbortSignal.timeout(15_000) });
      const type = r.headers.get('content-type') ?? 'application/octet-stream';
      let body = Buffer.from(await r.arrayBuffer());
      if (r.ok && type.startsWith('text/html')) body = Buffer.from(injectPolyfill(body.toString('utf8')));
      entry = { status: r.status, type, body };
      if (r.ok) remember(upstream, entry);
    } catch {
      res.writeHead(502, { 'content-type': 'text/plain' }).end('DevTools frontend unavailable (no internet on the provider?)');
      return true;
    }
  }
  res.writeHead(entry.status, {
    'content-type': entry.type,
    'cache-control': entry.status === 200 ? 'public, max-age=86400, immutable' : 'no-store',
  });
  res.end(entry.body);
  return true;
}
