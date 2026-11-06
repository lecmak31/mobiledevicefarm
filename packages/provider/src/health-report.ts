/**
 * Provider health assessment for the supervisor.
 *
 * The supervisor only asked whether the process responds — but a process can
 * respond long after the phone threads have gone silent. This bit us: after the
 * machine slept, all phones stopped reporting, `/healthz` still said "ok", the
 * supervisor saw no reason to restart, and the farm stood dead until morning.
 *
 * So the criterion is stricter: a provider is healthy when ANY of its phones
 * signalled recently. A provider with no phones is healthy by definition — an
 * empty rack isn't a failure and a restart would fix nothing.
 */

/** After how many milliseconds of silence we consider a provider unhealthy. */
export const SILENCE_THRESHOLD_MS = 90_000;

export interface HealthAssessment {
  status: 'ok' | 'degraded';
  /** Age of the freshest signal among all phones. */
  freshestSignalMs: number | null;
  devices: string[];
}

export function assessHealth(
  signalAges: Map<string, number>,
  progMs: number = SILENCE_THRESHOLD_MS
): HealthAssessment {
  const devices = [...signalAges.keys()];

  if (devices.length === 0) {
    // No phones is a normal state: someone unplugged the cables or the farm is
    // just starting up. A restart won't bring back phones that aren't there.
    return { status: 'ok', freshestSignalMs: null, devices };
  }

  const freshest = Math.min(...signalAges.values());

  return {
    status: freshest > progMs ? 'degraded' : 'ok',
    freshestSignalMs: freshest,
    devices,
  };
}
