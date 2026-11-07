import { describe, it, expect } from 'vitest';
import { allowedPeer } from '../src/api-access.js';

/** The iOS provider API has no login — only the server (this machine) may call it. */
describe('API providera iOS tylko dla tej maszyny', () => {
  it('serwer z localhosta może wszystko', () => {
    expect(allowedPeer('127.0.0.1', 'POST', '/devices/U/openurl')).toBe(true);
    expect(allowedPeer('::ffff:127.0.0.1', 'POST', '/devices/U/install')).toBe(true);
  });

  it('z sieci — żadnych poleceń ani artefaktów', () => {
    for (const [method, url] of [
      ['POST', '/devices/U/openurl'],
      ['POST', '/devices/U/install?name=a.ipa'],
      ['GET', '/artifacts/actions/123e4567-e89b-12d3-a456-426614174000'],
      ['GET', '/devices/U/mjpeg-not'],
      ['POST', '/devices/U/mjpeg'],
      ['GET', '/healthz'],
    ]) {
      expect(allowedPeer('192.168.33.10', method, url), `${method} ${url}`).toBe(false);
    }
  });

  it('podgląd MJPEG z sieci przechodzi — sprawdza go jednorazowy bilet', () => {
    expect(allowedPeer('192.168.33.10', 'GET', '/devices/U/mjpeg?ticket=abc&r=1')).toBe(true);
  });
});
