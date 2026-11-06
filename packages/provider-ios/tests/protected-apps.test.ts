import { describe, expect, it } from 'vitest';
import { isProtectedIosApp } from '../src/protected-apps.js';

describe('Ochrona infrastruktury WDA', () => {
  const wda = { bundle: 'pl.custom.wda', testRunnerBundle: 'pl.custom.runner' };
  it('chroni skonfigurowane identyfikatory i runnery, pozostawiając zwykłe aplikacje do usunięcia', () => {
    expect(isProtectedIosApp(wda.bundle, wda)).toBe(true);
    expect(isProtectedIosApp(wda.testRunnerBundle, wda)).toBe(true);
    expect(isProtectedIosApp('com.other.wda.xctrunner', wda)).toBe(true);
    expect(isProtectedIosApp('com.example.app', wda)).toBe(false);
  });
});
