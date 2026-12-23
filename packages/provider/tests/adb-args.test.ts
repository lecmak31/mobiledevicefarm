import { describe, expect, it } from 'vitest';
import { isDeviceSpec, isFarmPort, isHostSpec, isSafeSocketName, shellQuote } from '../src/android/adb-args.js';

describe('adb argument guards', () => {
  it('rejects shell metacharacters in specs', () => {
    expect(isDeviceSpec('tcp:1; touch /tmp/pwned')).toBe(false);
    expect(isDeviceSpec('tcp:8080$(id)')).toBe(false);
    expect(isDeviceSpec('localabstract:x`id`')).toBe(false);
    expect(isHostSpec('tcp:9000 && id')).toBe(false);
  });

  it('accepts ordinary device-side specs', () => {
    expect(isDeviceSpec('tcp:8080')).toBe(true);
    expect(isDeviceSpec('localabstract:chrome_devtools_remote')).toBe(true);
    expect(isDeviceSpec('jdwp:12345')).toBe(true);
    expect(isDeviceSpec('localfilesystem:/data/x')).toBe(false);
  });

  it('keeps the phone away from the farm machine own services', () => {
    for (const port of [22, 5037, 5432, 5433, 6379, 27905, 28001, 28003, 28099, 28100]) {
      expect(isFarmPort(port)).toBe(true);
      expect(isHostSpec(`tcp:${port}`)).toBe(false);
    }
    expect(isHostSpec('tcp:8080')).toBe(true);
    expect(isHostSpec('tcp:3000')).toBe(true);
    expect(isHostSpec('tcp:70000')).toBe(false);
    expect(isHostSpec('localabstract:x')).toBe(false);
  });

  it('accepts only plain socket names from the phone', () => {
    expect(isSafeSocketName('webview_devtools_remote_1234')).toBe(true);
    expect(isSafeSocketName('stetho_com.example_devtools_remote')).toBe(true);
    expect(isSafeSocketName('x;id;devtools_remote')).toBe(false);
    expect(isSafeSocketName('$(id)_devtools_remote')).toBe(false);
  });

  it('quotes for the phone shell, single quotes included', () => {
    expect(shellQuote("/sdcard/a b")).toBe("'/sdcard/a b'");
    expect(shellQuote("/sdcard/it's")).toBe("'/sdcard/it'\\''s'");
  });
});
