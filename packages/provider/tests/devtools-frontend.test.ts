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
