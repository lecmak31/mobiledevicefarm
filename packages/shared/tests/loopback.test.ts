import { describe, it, expect } from 'vitest';
import { isLoopbackAddress } from '../src/loopback.js';

describe('isLoopbackAddress', () => {
  it.each(['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1'])('%s is this machine', (a) => {
    expect(isLoopbackAddress(a)).toBe(true);
  });
  it.each(['192.168.33.47', '::ffff:192.168.33.47', '10.0.0.1', 'fe80::1', '127.0.0.1.evil', '', undefined, null])(
    '%s is not this machine',
    (a) => {
      expect(isLoopbackAddress(a)).toBe(false);
    }
  );
});
