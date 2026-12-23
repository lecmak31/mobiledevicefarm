import { describe, it, expect } from 'vitest';
import { allowedPeer } from '../src/api-access.js';

/** The iOS provider API has no login - only the server (this machine) may call it. */
describe('iOS provider API is for this machine only', () => {
  it('the server on localhost may do everything', () => {
    expect(allowedPeer('127.0.0.1', 'POST', '/devices/U/openurl')).toBe(true);
    expect(allowedPeer('::ffff:127.0.0.1', 'POST', '/devices/U/install')).toBe(true);
  });

  it('from the network - no commands or artifacts', () => {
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

  it('MJPEG preview from the network passes - a one-time ticket checks it', () => {
    expect(allowedPeer('192.168.33.10', 'GET', '/devices/U/mjpeg?ticket=abc&r=1')).toBe(true);
  });
});
