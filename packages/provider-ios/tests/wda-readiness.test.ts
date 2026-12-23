import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForWda } from '../src/wda-readiness.js';

describe('WDA readiness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('treats a WDA response as ready even after the launcher exited', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    await expect(waitForWda('http://localhost/status', 6000, {
      exitCode: 0, signalCode: null,
    })).resolves.toBeUndefined();
  });

  it('reports a failed start when the launcher died and WDA does not respond', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection reset')));
    await expect(waitForWda('http://localhost/status', 6000, {
      exitCode: 65, signalCode: null,
    })).rejects.toThrow(/code: 65/);
  });

  it('waits for the service after a transient error', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValue(new Response('{}')));
    const result = waitForWda('http://localhost/status', 6000);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(result).resolves.toBeUndefined();
  });

  it('exceeding the time budget is an error, not a successful resume', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
    const result = expect(waitForWda('http://localhost/status', 6000))
      .rejects.toThrow(/WDA did not respond/);
    await vi.advanceTimersByTimeAsync(6000);
    await result;
  });
});
