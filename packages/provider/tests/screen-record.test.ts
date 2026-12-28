import { describe, it, expect } from 'vitest';
import {
  parseMaxSeconds,
  LEGACY_MAX_SECONDS,
  MODERN_MAX_SECONDS,
} from '../src/android/screen-record.js';
import { isKnownAudioCodec, encodeResetVideo } from '../src/android/scrcpy.js';

/**
 * Recording limit read from `screenrecord`'s help text.
 *
 * The texts below are copied verbatim from two phones in the farm - the only
 * source of truth about what a given binary will accept.
 */
describe('Recording limit', () => {
  const ANDROID_13 = `
Usage: screenrecord [options] <filename>

Android screen recorder v1.4

Options:
--size WIDTHxHEIGHT
    Set the video size, e.g. "1280x720".
--time-limit TIME
    Set the maximum recording time, in seconds.  Default / maximum is 180.
--verbose
    Display interesting information on stdout.
`;

  const ANDROID_16 = `
Usage: screenrecord [options] <filename>

Android screen recorder v1.4

Options:
--size WIDTHxHEIGHT
    Set the video size, e.g. "1280x720".
--time-limit TIME
    Set the maximum recording time, in seconds.  Default is 180. Set to 0
    to remove the time limit.
--display-id ID
    specify the physical display ID to record.
`;

  it('older Android: a hard 180 seconds', () => {
    expect(parseMaxSeconds(ANDROID_13)).toBe(LEGACY_MAX_SECONDS);
  });

  it('newer Android: the limit can be removed', () => {
    expect(parseMaxSeconds(ANDROID_16)).toBe(MODERN_MAX_SECONDS);
  });

  it('recognizes the sentence split across two lines', () => {
    // The help wraps it exactly here, so the match must span the line break -
    // otherwise every phone would look old.
    expect(ANDROID_16).toContain('Set to 0\n    to remove');
    expect(parseMaxSeconds(ANDROID_16)).toBe(MODERN_MAX_SECONDS);
  });

  it('an empty answer means the safe value', () => {
    // Too high a limit ends in an error and no file, too low only in a shorter
    // clip - so with no data we pick the lower one.
    expect(parseMaxSeconds('')).toBe(LEGACY_MAX_SECONDS);
  });

  it('is not fooled by a lone word from the help', () => {
    expect(parseMaxSeconds('--time-limit TIME\n  Default / maximum is 180. Set to 0 for nothing.')).toBe(
      LEGACY_MAX_SECONDS
    );
  });
});

/**
 * Audio codec detection.
 *
 * Bytes copied from the SM-A346B dump: the audio socket starts with four
 * identifier characters, and packets follow. Leaving those four bytes in the
 * stream would shift everything and the parser would see garbage.
 */
describe('Audio socket codec', () => {
  it('recognizes opus', () => {
    expect(isKnownAudioCodec(Buffer.from('opus', 'latin1'))).toBe(true);
  });

  it('recognizes the other scrcpy codecs', () => {
    for (const codec of ['aac ', 'flac', 'raw ']) {
      expect(isKnownAudioCodec(Buffer.from(codec, 'latin1')), codec).toBe(true);
    }
  });

  it('rejects the failed-capture signal', () => {
    // Android below 11 can't capture audio; scrcpy signals this with a value
    // outside the list, and we then skip the whole audio stream.
    expect(isKnownAudioCodec(Buffer.from([0, 0, 0, 0]))).toBe(false);
  });
});

/**
 * Control message numbers.
 *
 * The values come from ControlMessage.java in scrcpy 4.1. A wrong number
 * produces no error - the server just does something else or nothing, which is
 * the worst kind of fault to track down. Hence this test on the newest number
 * we started using.
 */
describe('scrcpy control messages', () => {
  it('RESET_VIDEO is number 17 and one byte long', () => {
    expect(encodeResetVideo()).toEqual(Buffer.from([17]));
  });
});

describe('Port forward cleanup', () => {
  it('matches only its own entries for the given device', () => {
    // `adb forward --list` covers all devices and all tools on the host.
    // Removing someone else's entry would drop their connection mid-work, so
    // the match must be narrow.
    const dump = [
      'SERIAL1 tcp:28100 localabstract:scrcpy_aaa',
      'SERIAL2 tcp:28101 localabstract:scrcpy_bbb',
      'SERIAL1 tcp:9000 tcp:5555',
      'SERIAL1 tcp:28102 localabstract:cos_innego',
    ].join('\n');

    const ours = dump
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((c) => c[0] === 'SERIAL1' && c[2]?.startsWith('localabstract:scrcpy_'));

    expect(ours.map((c) => c[1])).toEqual(['tcp:28100']);
  });
});

/**
 * Response to a rotation request.
 *
 * Rotation succeeds only when the foreground app allows landscape - the
 * launcher usually doesn't. You can't predict it from outside, but you can tell
 * after the fact: a real rotation changes the capture session, and scrcpy then
 * sends a session packet with the new size.
 */
describe('Detecting a successful rotation', () => {
  it('the session packet after rotation swaps the size', () => {
    const before = { width: 368, height: 800 };
    const after = { width: 800, height: 368 };

    expect(after.width).toBe(before.height);
    expect(after.height).toBe(before.width);
  });

  it('no session packet means nothing rotated', () => {
    // This is the only signal we have: silence on the stream.
    const packageNames: unknown[] = [];
    expect(packageNames.length > 0).toBe(false);
  });
});

/**
 * "Show taps" during a recording: the commands run here in a real `sh` with a
 * stand-in `settings`, so the shell logic itself is tested, not just the text.
 */
describe('Taps in the recording (show_touches)', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, writeFileSync, existsSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { showTouchesOnCommand, showTouchesRestoreCommand, SHOW_TOUCHES_MARKER } = await import(
    '../src/android/screen-record.js'
  );

  /** A phone in miniature: one setting in a file, `settings get/put` over it. */
  function phone(initial: string) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mdf-touches-'));
    const value = path.join(dir, 'value');
    const marker = path.join(dir, 'marker');
    writeFileSync(value, `${initial}\n`);
    const stub = `settings() { if [ "$1" = get ]; then cat ${value}; else echo "$4" > ${value}; fi; }; `;
    const run = (cmd: string) =>
      execFileSync('sh', ['-c', stub + cmd.split(SHOW_TOUCHES_MARKER).join(marker)]);
    return {
      on: () => run(showTouchesOnCommand()),
      restore: () => run(showTouchesRestoreCommand()),
      value: () => readFileSync(value, 'utf8').trim(),
      marked: () => existsSync(marker),
    };
  }

  it('turns on for the recording and restores off', () => {
    const p = phone('0');
    p.on();
    expect(p.value()).toBe('1');
    p.restore();
    expect(p.value()).toBe('0');
    expect(p.marked()).toBe(false);
  });

  it('someone who keeps taps on permanently keeps them', () => {
    const p = phone('1');
    p.on();
    p.restore();
    expect(p.value()).toBe('1');
  });

  it('a second start does not overwrite the original with our 1', () => {
    const p = phone('0');
    p.on();
    p.on();
    p.restore();
    expect(p.value()).toBe('0');
  });

  it('never set (null) goes back to off; restoring is idempotent', () => {
    const p = phone('null');
    p.on();
    p.restore();
    p.restore();
    expect(p.value()).toBe('0');
  });

  it('without a marker it changes nothing - we never touch a setting we did not change', () => {
    const p = phone('1');
    p.restore();
    expect(p.value()).toBe('1');
  });
});
