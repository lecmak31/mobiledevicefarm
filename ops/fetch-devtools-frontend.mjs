#!/usr/bin/env node
/**
 * Download a complete Chrome DevTools frontend build for one Chromium revision,
 * for farms whose provider has no internet (the provider serves it from disk -
 * see packages/provider/src/android/devtools-frontend.ts).
 *
 * Google publishes per-revision builds but no file listing, so we crawl: start at
 * the entry pages and follow every relative path quoted in the files we fetch
 * (static and dynamic imports, CSS, JSON, images). A path that 404s is skipped -
 * the crawl over-collects candidates on purpose.
 *
 * Usage: node ops/fetch-devtools-frontend.mjs <revision> <out-dir>
 *   e.g. node ops/fetch-devtools-frontend.mjs 049750111b1e5c11565c792b2aeed5541f332bad \
 *          packages/provider/vendor/devtools-frontend
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [rev, outRoot] = process.argv.slice(2);
if (!/^[0-9a-f]{7,40}$/.test(rev ?? '') || !outRoot) {
  console.error('Usage: node ops/fetch-devtools-frontend.mjs <revision> <out-dir>');
  process.exit(1);
}

const BASE = `https://chrome-devtools-frontend.appspot.com/serve_rev/@${rev}/`;
const OUT = path.join(outRoot, rev);
const ENTRIES = [
  'inspector.html',
  'devtools_app.html',
  'entrypoints/inspector/inspector.js',
  'entrypoints/devtools_app/devtools_app.js',
  // Built at runtime from the locale name, so no file quotes it whole. en-US is
  // what the frontend falls back to; without it the UI stays blank.
  'core/i18n/locales/en-US.json',
];
const TEXT = /\.(?:html|js|mjs|css|json|svg|map)$/;
const ASSET = /\.(?:js|mjs|css|json|svg|png|avif|gif|jpg|woff2?|html|wasm)$/;
// Quoted relative-looking paths; resolved against the file that mentions them.
const QUOTED = /["'`]((?:\.{1,2}\/)*[A-Za-z0-9_\-][A-Za-z0-9_\-./]*\.(?:js|mjs|css|json|svg|png|avif|gif|jpg|woff2?|html|wasm))["'`]/g;

const seen = new Set();
const queue = [...ENTRIES];
let fetched = 0;
let bytes = 0;

function resolveRel(from, ref) {
  // `./x` and `../x` are relative to the referring file; a bare `a/b.js` in this
  // build is relative to the root (e.g. module paths in JSON/maps).
  const base = ref.startsWith('.') ? path.posix.dirname(from) : '';
  const p = path.posix.normalize(path.posix.join(base, ref));
  return p.startsWith('..') ? null : p;
}

async function worker() {
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    seen.add(rel);
    let res;
    try {
      res = await fetch(BASE + rel, { signal: AbortSignal.timeout(20_000) });
    } catch {
      continue;
    }
    if (!res.ok) continue;
    const buf = Buffer.from(await res.arrayBuffer());
    const file = path.join(OUT, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buf);
    fetched++;
    bytes += buf.length;
    if (TEXT.test(rel)) {
      for (const m of buf.toString('utf8').matchAll(QUOTED)) {
        const next = resolveRel(rel, m[1]);
        if (next && ASSET.test(next) && !seen.has(next)) queue.push(next);
      }
    }
  }
}

await mkdir(OUT, { recursive: true });
// Workers drain a shared queue; a few rounds catch items queued after a worker quit.
for (let round = 0; round < 3 && queue.length; round++) {
  await Promise.all(Array.from({ length: 16 }, worker));
}
console.log(`DevTools frontend @${rev}: ${fetched} files, ${(bytes / 1048576).toFixed(1)} MB → ${OUT}`);
if (!fetched) process.exit(1);
