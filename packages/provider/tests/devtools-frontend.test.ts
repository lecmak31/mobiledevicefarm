import { describe, it, expect } from 'vitest';
import { upstreamUrlFor, injectPolyfill } from '../src/android/devtools-frontend.js';

describe('DevTools frontend proxy - path guard', () => {
  it('maps a revision path to Google\'s per-revision build', () => {
    expect(upstreamUrlFor('/devtools-ui/@abc1234/entrypoints/inspector/inspector.js')).toBe(
      'https://chrome-devtools-frontend.appspot.com/serve_rev/@abc1234/entrypoints/inspector/inspector.js'
    );
  });

  it('rejects traversal, odd characters and non-hex revisions', () => {
    expect(upstreamUrlFor('/devtools-ui/@abc1234/../../etc')).toBeNull();
    expect(upstreamUrlFor('/devtools-ui/@abc1234/a//b')).toBeNull();
    expect(upstreamUrlFor('/devtools-ui/@abc1234/x?y')).toBeNull();
    expect(upstreamUrlFor('/devtools-ui/@nothex!/inspector.html')).toBeNull();
    expect(upstreamUrlFor('/other/@abc1234/inspector.html')).toBeNull();
  });
});

describe('DevTools frontend - randomUUID polyfill', () => {
  it('loads the polyfill before the frontend module', () => {
    const out = injectPolyfill('<head><script type="module" src="./entrypoints/inspector/inspector.js"></script>');
    expect(out.indexOf('mdf-polyfill.js')).toBeGreaterThan(-1);
    expect(out.indexOf('mdf-polyfill.js')).toBeLessThan(out.indexOf('type="module"'));
  });
});

describe('DevTools frontend — offline copy on disk', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, utimesSync } = await import('node:fs');
  const os = await import('node:os');
  const p = await import('node:path');
  const { loadFrontendFile, localRevisions, __testing } = await import('../src/android/devtools-frontend.js');

  const dir = mkdtempSync(p.join(os.tmpdir(), 'mdf-fe-'));
  const put = (rev: string, rel: string, body: string) => {
    mkdirSync(p.dirname(p.join(dir, rev, rel)), { recursive: true });
    writeFileSync(p.join(dir, rev, rel), body);
  };
  put('aaaaaaa', 'inspector.html', '<script type="module" src="./x.js"></script>');
  put('aaaaaaa', 'core/a.js', 'old');
  put('bbbbbbb', 'core/a.js', 'new');
  utimesSync(p.join(dir, 'aaaaaaa'), new Date(1000), new Date(1000));
  const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;

  it('serves the exact revision from disk without touching the network, with the polyfill injected', async () => {
    __testing.resetOffline();
    const html = await loadFrontendFile('aaaaaaa', 'inspector.html', { dir, fetchImpl: offline });
    expect(html?.type).toContain('text/html');
    expect(html?.body.toString()).toContain('mdf-polyfill.js');
  });

  it('no internet and an unknown revision → the newest copy on disk', async () => {
    __testing.resetOffline();
    expect(localRevisions(dir)[0]).toBe('bbbbbbb');
    const f = await loadFrontendFile('ccccccc', 'core/a.js', { dir, fetchImpl: offline });
    expect(f?.body.toString()).toBe('new');
  });

  it('after a failed fetch, later files skip the network for a while', async () => {
    __testing.resetOffline();
    let calls = 0;
    const counting = (async () => { calls++; throw new Error('offline'); }) as unknown as typeof fetch;
    await loadFrontendFile('ccccccc', 'core/a.js', { dir, fetchImpl: counting, now: 0 });
    await loadFrontendFile('ccccccc', 'core/a.js', { dir, fetchImpl: counting, now: 60_000 });
    expect(calls).toBe(1);
  });

  it('nothing on disk and no internet → null (the route answers 502)', async () => {
    __testing.resetOffline();
    expect(await loadFrontendFile('ccccccc', 'x.js', { dir: p.join(dir, 'missing'), fetchImpl: offline })).toBeNull();
  });
});
