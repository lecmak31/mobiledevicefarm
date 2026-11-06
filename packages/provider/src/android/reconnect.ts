import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pino from 'pino';

const launch = promisify(execFile);

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
});

/**
 * Attempt to recover a phone whose connection has hung.
 *
 * `adb reconnect` drops and re-establishes the adb server's connection to a
 * device that is STILL on the USB bus. It fixes one specific symptom: a phone
 * visible in the list but in the `offline` state.
 *
 * What it won't do: bring back a phone that vanished from `adb devices`. There's
 * nothing to reconnect there — it's the cable, hub, or port. So we try ONLY on
 * `offline`, rather than firing at every failure and cluttering the log with
 * attempts that by definition can't succeed.
 *
 * Intervals grow, because a phone hung for good won't recover from being asked
 * more often, and each attempt is a second of adb-server lock for the rest.
 */

export const RETRY_INTERVALS_MS = [20_000, 60_000, 180_000];

interface Attempt {
  timer: ReturnType<typeof setTimeout>;
  attemptNumber: number;
}

const inProgress = new Map<string, Attempt>();

export interface AttemptResult {
  serial: string;
  attemptNumber: number;
  succeeded: boolean;
  message: string;
}

type Listener = (result: AttemptResult) => void;

async function tryReconnectOnce(serial: string): Promise<AttemptResult & { attemptNumber: number }> {
  try {
    const { stdout, stderr } = await launch('adb', ['-s', serial, 'reconnect'], {
      timeout: 10_000,
    });
    const message = `${stdout}${stderr}`.trim() || 'no response';
    // `adb reconnect` replies "reconnecting <serial> [...]" even when nothing
    // comes of it — success is decided only by the return to the `device`
    // state, which the tracker will see.
    return { serial, attemptNumber: 0, succeeded: !/error|not found|no devices/i.test(message), message };
  } catch (err) {
    return {
      serial,
      attemptNumber: 0,
      succeeded: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Starts a series of attempts for a device in the `offline` state.
 *
 * Calling it again for the same phone doesn't multiply the series — otherwise
 * state flapping (offline → device → offline) would spawn several parallel
 * chains of attempts.
 */
export function scheduleRecovery(serial: string, onResult?: Listener): void {
  if (inProgress.has(serial)) return;

  const schedule = (attemptNumber: number) => {
    if (attemptNumber >= RETRY_INTERVALS_MS.length) {
      inProgress.delete(serial);
      logger.warn({ serial, prob: RETRY_INTERVALS_MS.length }, 'Recovery failed');
      return;
    }

    const timer = setTimeout(async () => {
      const result = { ...(await tryReconnectOnce(serial)), attemptNumber: attemptNumber + 1 };
      logger.info(
        { serial, attempt: result.attemptNumber, succeeded: result.succeeded, message: result.message },
        'Phone recovery attempt'
      );
      onResult?.(result);
      schedule(attemptNumber + 1);
    }, RETRY_INTERVALS_MS[attemptNumber]);

    inProgress.set(serial, { timer, attemptNumber });
  };

  schedule(0);
}

/**
 * Stops the series — the phone is back to ready or has vanished from the bus.
 *
 * In both cases further attempts are pointless: the first needs no help, the
 * second can't be recovered this way.
 */
export function cancelRecovery(serial: string): void {
  const attemptNo = inProgress.get(serial);
  if (!attemptNo) return;
  clearTimeout(attemptNo.timer);
  inProgress.delete(serial);
}

export const __testing = { inProgress };
