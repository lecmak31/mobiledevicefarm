import { describe, it, expect } from 'vitest';
import { devtoolsUrls } from '../src/lib/devtools-url';

const REV = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

describe('devtoolsUrls', () => {
  it('wss stream → frontend over https from the same port, socket over wss', () => {
    const u = devtoolsUrls('wss://10.0.0.5:28004', 'T0k-en_', REV);
    expect(u.hosted).toBe(`https://10.0.0.5:28004/devtools-ui/@${REV}/inspector.html?wss=10.0.0.5:28004/devtools/T0k-en_`);
    expect(u.bundled).toBe('devtools://devtools/bundled/inspector.html?wss=10.0.0.5:28004/devtools/T0k-en_');
  });

  it('plain ws (no TLS) → frontend over http from the same port, socket over ws', () => {
    const u = devtoolsUrls('ws://10.0.0.5:28004', 'abc', REV);
    expect(u.hosted).toBe(`http://10.0.0.5:28004/devtools-ui/@${REV}/inspector.html?ws=10.0.0.5:28004/devtools/abc`);
    expect(u.bundled).toBe('devtools://devtools/bundled/inspector.html?ws=10.0.0.5:28004/devtools/abc');
  });

  it('unknown or malformed revision → no hosted frontend', () => {
    expect(devtoolsUrls('wss://h:1', 't', null).hosted).toBeNull();
    expect(devtoolsUrls('wss://h:1', 't', 'zz/../x').hosted).toBeNull();
  });

  it('host-less stream URL takes the page host', () => {
    const u = devtoolsUrls('wss://:28004', 't', REV, 'farm.lan');
    expect(u.bundled).toBe('devtools://devtools/bundled/inspector.html?wss=farm.lan:28004/devtools/t');
  });
});
