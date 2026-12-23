import { describe, it, expect } from 'vitest';
import { assessHealth, SILENCE_THRESHOLD_MS } from '../src/health-report.js';

/**
 * Provider health as seen by the supervisor.
 *
 * The provider process can respond when the phone threads have long gone
 * silent - this happened after the machine slept: `/healthz` said "ok", the
 * supervisor saw no reason to restart, and the farm stood dead until morning.
 * So the criterion must be about the PHONES, not the process.
 */
describe('Provider health assessment', () => {
  it('a fresh heartbeat from even one phone is enough', () => {
    // One silent phone is that phone's problem (cable, restart), not a reason
    // to kill the provider serving the rest.
    const assessment = assessHealth(new Map([['A', 3_000], ['B', 5 * 60_000]]));

    expect(assessment.status).toBe('ok');
    expect(assessment.freshestSignalMs).toBe(3_000);
  });

  it('silence from all phones is a provider failure', () => {
    const assessment = assessHealth(new Map([['A', 5 * 60_000], ['B', 6 * 60_000]]));

    expect(assessment.status).toBe('degraded');
  });

  it('a provider with no phones is healthy', () => {
    // An empty rack isn't a failure: a restart won't bring back phones no one
    // plugged in. Otherwise the supervisor would restart in circles.
    expect(assessHealth(new Map()).status).toBe('ok');
  });

  it('the threshold boundary does not flip the assessment', () => {
    expect(assessHealth(new Map([['A', SILENCE_THRESHOLD_MS]])).status).toBe('ok');
    expect(assessHealth(new Map([['A', SILENCE_THRESHOLD_MS + 1]])).status).toBe('degraded');
  });
});
