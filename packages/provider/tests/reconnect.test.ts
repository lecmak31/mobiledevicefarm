import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { scheduleRecovery, cancelRecovery, RETRY_INTERVALS_MS, __testing } from '../src/android/reconnect.js';

/**
 * Recovering a phone whose connection has hung.
 *
 * `adb reconnect` fixes one symptom: a phone present on the bus but in the
 * `offline` state. It won't bring back a device that vanished from the bus -
 * there's nothing to reconnect there. That distinction is the crux, since
 * firing at every failure would clutter the log with attempts that by
 * definition can't succeed.
 */
describe('Connection recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __testing.inProgress.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not retry immediately - gives the phone a chance to come back on its own', () => {
    scheduleRecovery('SER1');

    // A hung transport often rights itself within a dozen-odd seconds; an
    // immediate attempt would lock the adb server for no reason.
    expect(__testing.inProgress.has('SER1')).toBe(true);
    vi.advanceTimersByTime(RETRY_INTERVALS_MS[0] - 1000);
    expect(__testing.inProgress.has('SER1')).toBe(true);
  });

  it('a repeated report does not multiply retry chains', () => {
    // State flapping (offline → device → offline) can arrive several times a
    // second; several parallel chains of attempts would fight over the adb server.
    scheduleRecovery('SER1');
    scheduleRecovery('SER1');
    scheduleRecovery('SER1');

    expect(__testing.inProgress.size).toBe(1);
  });

  it('the phone coming back stops further attempts', () => {
    scheduleRecovery('SER1');
    cancelRecovery('SER1');

    expect(__testing.inProgress.has('SER1')).toBe(false);
  });

  it('cancelling a nonexistent chain breaks nothing', () => {
    expect(() => cancelRecovery('NIE-MA')).not.toThrow();
  });

  it('intervals grow rather than stay constant', () => {
    // A phone hung for good won't recover from being asked more often, and
    // each attempt is a second of adb-server lock for the rest.
    expect(RETRY_INTERVALS_MS).toEqual([...RETRY_INTERVALS_MS].sort((a, b) => a - b));
    expect(new Set(RETRY_INTERVALS_MS).size).toBe(RETRY_INTERVALS_MS.length);
  });
});
