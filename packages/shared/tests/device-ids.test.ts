import { describe, it, expect } from 'vitest';
import { isDeviceSerial, isSessionId } from '../src/device-ids.js';

describe('Identifiers that reach file paths and provider URLs', () => {
  it('device serials: what adb and go-ios report passes, path tricks do not', () => {
    expect(isDeviceSerial('RZCW82JZ5EK')).toBe(true);
    expect(isDeviceSerial('192.168.1.20:5555')).toBe(true);
    expect(isDeviceSerial('00008150-001131CA1AE1401C')).toBe(true);
    for (const bad of ['', '../x', 'a/b', '.x', '-x', 'a b', 'a;b', 'a$(b)']) expect(isDeviceSerial(bad), bad).toBe(false);
  });

  it('session ids are UUIDs only', () => {
    expect(isSessionId('3f2c1a7e-9b8d-4c6e-a1f0-123456789abc')).toBe(true);
    for (const bad of ['', 's1', '../../etc/passwd', '3f2c1a7e-9b8d-4c6e-a1f0-123456789abc/x']) expect(isSessionId(bad), bad).toBe(false);
  });
});
