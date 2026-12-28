import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pino from 'pino';

const exec = promisify(execFile);
const logger = pino({ level: process.env.NODE_ENV === 'production' ? 'info' : 'debug' });

/**
 * How many seconds recording is allowed on a given phone.
 *
 * The limit is imposed by Android itself, not us: up to version 13 the
 * `screenrecord` binary rejects a value outside [1,180] and creates no file.
 * Android 14 raised the limit, and `--time-limit 0` removes it entirely.
 *
 * We don't check the OS version — we ask the binary for its own help text. The
 * version number says what should work, while the help says what this
 * particular binary will accept; vendors can swap one without the other.
 */

export const LEGACY_MAX_SECONDS = 180;

/**
 * Upper bound for newer Androids. The OS itself allows recording without end,
 * but the file sits on the phone and comes over `adb pull` — half an hour at
 * 480p is already a few hundred megabytes, and a full device storage is a
 * problem only the next person will notice.
 */
export const MODERN_MAX_SECONDS = 1800;

/** Whether the binary's help describes a removable limit (Android 14+). */
export function parseMaxSeconds(helpText: string): number {
  return /set to 0\s+to remove the time limit/is.test(helpText)
    ? MODERN_MAX_SECONDS
    : LEGACY_MAX_SECONDS;
}

const cache = new Map<string, number>();

export async function maxRecordingSeconds(serial: string): Promise<number> {
  const cached = cache.get(serial);
  if (cached !== undefined) return cached;

  let max = LEGACY_MAX_SECONDS;
  try {
    // `screenrecord --help` prints the help to stderr and exits with an error code.
    const { stdout, stderr } = await exec('adb', ['-s', serial, 'shell', 'screenrecord', '--help'])
      .catch((err: { stdout?: string; stderr?: string }) => ({
        stdout: err.stdout ?? '',
        stderr: err.stderr ?? '',
      }));
    max = parseMaxSeconds(`${stdout}${stderr}`);
  } catch (err) {
    // With no answer we keep the safe value: too high ends in an error and no
    // recording, too low only in a shorter clip.
    logger.warn({ err, serial }, 'Could not read the recording limit — keeping 180 s');
  }

  cache.set(serial, max);
  logger.info({ serial, max }, 'Device recording limit');
  return max;
}

/** Clears the cached limit — the phone may have been swapped on the same port. */
export function forgetRecordingLimit(serial: string): void {
  cache.delete(serial);
}

/**
 * Recording size matched to the phone's aspect ratio.
 *
 * We used to force a fixed 480x854. On a 1080x2340 (19.5:9) phone that is
 * ~16:9, so `screenrecord` scaled the screen into a mismatched frame and the
 * clip came out stretched. We compute the size from the real `wm size`, scaling
 * the SHORTER side to ~480 and rounding to even (the encoder requires it). We
 * don't enlarge smaller screens. When the size can't be read we return null and
 * the recording goes at native resolution — a bigger file, but no distortion.
 *
 * Note: file size is driven mainly by `--bit-rate`, not this size — the size
 * governs aspect ratio and sharpness, not megabytes.
 */
export async function recordingSize(serial: string): Promise<string | null> {
  try {
    const { stdout } = await exec('adb', ['-s', serial, 'shell', 'wm', 'size']);
    // "Override size" wins if someone overrode the size; otherwise "Physical size".
    const m =
      stdout.match(/Override size:\s*(\d+)x(\d+)/i) ??
      stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
    if (!m) return null;
    const w = parseInt(m[1], 10);
    const h = parseInt(m[2], 10);
    if (!w || !h) return null;
    const scaleFactor = Math.min(480 / Math.min(w, h), 1);
    const even = (n: number) => Math.max(2, Math.round((n * scaleFactor) / 2) * 2);
    return `${even(w)}x${even(h)}`;
  } catch (err) {
    logger.warn({ err, serial }, 'Could not read the screen size — recording at native resolution');
    return null;
  }
}

/**
 * "Show taps" for the length of a recording.
 *
 * Android draws the dot itself, as a system overlay, so `screenrecord` burns it
 * into the clip — every touch, whoever made it: the farm, Appium, a finger on
 * the glass. No sync between the video and an action log is needed.
 *
 * It is a phone-wide setting, so it has to go back to what it was. The
 * previous value lives in a marker file ON THE PHONE, not in provider memory:
 * a provider restart mid-recording must not leave dots on for the next person.
 * The marker is written only when absent, so a second start (or a start after
 * a crash) never overwrites the real original with our own `1`. Restoring is
 * idempotent and runs at stop, when `screenrecord` ends on its own, and in the
 * session cleanup.
 */
export const SHOW_TOUCHES_MARKER = '/data/local/tmp/mdf-show-touches.prev';

/** One shell round-trip: remember the current value (once), then turn the dots on. */
export function showTouchesOnCommand(): string {
  const m = SHOW_TOUCHES_MARKER;
  return `[ -f ${m} ] || settings get system show_touches > ${m}; settings put system show_touches 1`;
}

/**
 * Put the value back — only when it wasn't `1` before (someone who keeps taps
 * on for themselves keeps them). Without a marker it does nothing: we never
 * touch a setting we didn't change.
 */
export function showTouchesRestoreCommand(): string {
  const m = SHOW_TOUCHES_MARKER;
  return `if [ -f ${m} ]; then [ "$(cat ${m})" = "1" ] || settings put system show_touches 0; rm -f ${m}; fi`;
}
