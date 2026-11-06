import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForWda } from '../src/wda-readiness.js';

describe('Gotowość WDA', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uznaje odpowiedź WDA za gotowość także po zakończeniu launchera', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    await expect(waitForWda('http://localhost/status', 6000, {
      exitCode: 0, signalCode: null,
    })).resolves.toBeUndefined();
  });

  it('zgłasza nieudany start, gdy launcher umarł, a WDA nie odpowiada', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection reset')));
    await expect(waitForWda('http://localhost/status', 6000, {
      exitCode: 65, signalCode: null,
    })).rejects.toThrow(/code: 65/);
  });

  it('czeka na usługę po przejściowym błędzie', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValue(new Response('{}')));
    const result = waitForWda('http://localhost/status', 6000);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(result).resolves.toBeUndefined();
  });

  it('przekroczenie budżetu jest błędem, a nie udanym wznowieniem', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 503 })));
    const result = expect(waitForWda('http://localhost/status', 6000))
      .rejects.toThrow(/WDA did not respond/);
    await vi.advanceTimersByTimeAsync(6000);
    await result;
  });
});
