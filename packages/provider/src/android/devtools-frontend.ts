import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
 * Frontend builds shipped on disk, for providers without internet:
 * `<dir>/<revision>/…` as written by ops/fetch-devtools-frontend.mjs (the offline
 * bundle puts one there). Default: packages/provider/vendor/devtools-frontend.
 */
const LOCAL_DIR =
  process.env.DEVTOOLS_FRONTEND_DIR ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../vendor/devtools-frontend');

/** Revisions available on disk, newest-modified first (the fallback is the first). */
export function localRevisions(dir: string = LOCAL_DIR): string[] {
  try {
    return readdirSync(dir)
      .filter((d) => /^[0-9a-f]{7,40}$/.test(d) && statSync(path.join(dir, d)).isDirectory())
      .sort((a, b) => statSync(path.join(dir, b)).mtimeMs - statSync(path.join(dir, a)).mtimeMs);
  } catch {
    return [];
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
};

async function readLocal(dir: string, rev: string, rest: string): Promise<Cached | null> {
  const file = path.join(dir, rev, rest);
  if (!file.startsWith(path.join(dir, rev) + path.sep) || !existsSync(file)) return null;
  const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
  let body: Buffer = await readFile(file);
  if (type.startsWith('text/html')) body = Buffer.from(injectPolyfill(body.toString('utf8')));
  return { status: 200, type, body };
}

/**
 * After a failed upstream fetch, go straight to the disk copy for a while instead
 * of waiting out a timeout on each of the frontend's ~500 files.
 */
const OFFLINE_HOLD_MS = 5 * 60_000;
let offlineUntil = 0;

/** `DEVTOOLS_FRONTEND_OFFLINE=1`: a farm known to have no internet never tries Google. */
const NEVER_FETCH = process.env.DEVTOOLS_FRONTEND_OFFLINE === '1';

/**
 * Where one frontend file comes from, in order:
 *  1. the exact revision on disk (offline bundle),
 *  2. Google's build for that revision (cached in memory),
 *  3. no internet → the newest revision on disk. A newer frontend drives an older
 *     WebView well enough — the same thing chrome://inspect's bundled DevTools does.
 */
export async function loadFrontendFile(
  rev: string,
  rest: string,
  opts: { dir?: string; fetchImpl?: typeof fetch; now?: number } = {}
): Promise<Cached | null> {
  const dir = opts.dir ?? LOCAL_DIR;
  const now = opts.now ?? Date.now();
  const exact = await readLocal(dir, rev, rest);
  if (exact) return exact;

  const upstream = `${UPSTREAM}/@${rev}/${rest}`;
  const cached = cache.get(upstream);
  if (cached) return cached;
  if (!NEVER_FETCH && now >= offlineUntil) {
    try {
      const r = await (opts.fetchImpl ?? fetch)(upstream, { signal: AbortSignal.timeout(8_000) });
      const type = r.headers.get('content-type') ?? 'application/octet-stream';
      let body = Buffer.from(await r.arrayBuffer());
      if (r.ok && type.startsWith('text/html')) body = Buffer.from(injectPolyfill(body.toString('utf8')));
      const entry = { status: r.status, type, body };
      if (r.ok) remember(upstream, entry);
      return entry;
    } catch {
      offlineUntil = now + OFFLINE_HOLD_MS;
    }
  }
  const fallback = localRevisions(dir).find((r) => r !== rev);
  return fallback ? readLocal(dir, fallback, rest) : null;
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
  const m = /^\/devtools-ui\/@([0-9a-f]{7,40})\/(.+)$/.exec(pathname)!;
  const entry = await loadFrontendFile(m[1], m[2]);
  if (!entry) {
    res
      .writeHead(502, { 'content-type': 'text/plain' })
      .end('DevTools frontend unavailable: no internet on the provider and no offline copy (ops/fetch-devtools-frontend.mjs)');
    return true;
  }
  res.writeHead(entry.status, {
    'content-type': entry.type,
    'cache-control': entry.status === 200 ? 'public, max-age=86400, immutable' : 'no-store',
  });
  res.end(entry.body);
  return true;
}

export const __testing = {
  resetOffline: () => {
    offlineUntil = 0;
    cache.clear();
    cacheBytes = 0;
  },
};
