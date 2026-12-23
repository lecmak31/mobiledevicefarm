import { describe, expect, it } from 'vitest';
import { isProtectedIosApp } from '../src/protected-apps.js';

describe('WDA infrastructure protection', () => {
  const wda = { bundle: 'pl.custom.wda', testRunnerBundle: 'pl.custom.runner' };
  it('protects configured bundle IDs and runners, leaving regular apps removable', () => {
    expect(isProtectedIosApp(wda.bundle, wda)).toBe(true);
    expect(isProtectedIosApp(wda.testRunnerBundle, wda)).toBe(true);
    expect(isProtectedIosApp('com.other.wda.xctrunner', wda)).toBe(true);
    expect(isProtectedIosApp('com.example.app', wda)).toBe(false);
  });
});
