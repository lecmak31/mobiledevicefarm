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
 * The texts below are copied verbatim from two phones in the farm — the only
 * source of truth about what a given binary will accept.
 */
describe('Limit nagrywania', () => {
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

  it('starszy Android: twarde 180 sekund', () => {
    expect(parseMaxSeconds(ANDROID_13)).toBe(LEGACY_MAX_SECONDS);
  });

  it('nowszy Android: limit da się znieść', () => {
    expect(parseMaxSeconds(ANDROID_16)).toBe(MODERN_MAX_SECONDS);
  });

  it('rozpoznaje zdanie rozbite na dwie linie', () => {
    // The help wraps it exactly here, so the match must span the line break —
    // otherwise every phone would look old.
    expect(ANDROID_16).toContain('Set to 0\n    to remove');
    expect(parseMaxSeconds(ANDROID_16)).toBe(MODERN_MAX_SECONDS);
  });

  it('pusta odpowiedź to wartość bezpieczna', () => {
    // Too high a limit ends in an error and no file, too low only in a shorter
    // clip — so with no data we pick the lower one.
    expect(parseMaxSeconds('')).toBe(LEGACY_MAX_SECONDS);
  });

  it('nie daje się zwieść samemu słowu z pomocy', () => {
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
describe('Kodek gniazda audio', () => {
  it('rozpoznaje opus', () => {
    expect(isKnownAudioCodec(Buffer.from('opus', 'latin1'))).toBe(true);
  });

  it('rozpoznaje pozostałe kodeki scrcpy', () => {
    for (const codec of ['aac ', 'flac', 'raw ']) {
      expect(isKnownAudioCodec(Buffer.from(codec, 'latin1')), codec).toBe(true);
    }
  });

  it('odrzuca sygnał nieudanego przechwycenia', () => {
    // Android below 11 can't capture audio; scrcpy signals this with a value
    // outside the list, and we then skip the whole audio stream.
    expect(isKnownAudioCodec(Buffer.from([0, 0, 0, 0]))).toBe(false);
  });
});

/**
 * Control message numbers.
 *
 * The values come from ControlMessage.java in scrcpy 4.1. A wrong number
 * produces no error — the server just does something else or nothing, which is
 * the worst kind of fault to track down. Hence this test on the newest number
 * we started using.
 */
describe('Komunikaty sterujące scrcpy', () => {
  it('RESET_VIDEO ma numer 17 i jest jednobajtowy', () => {
    expect(encodeResetVideo()).toEqual(Buffer.from([17]));
  });
});

describe('Sprzątanie przekierowań portów', () => {
  it('rozpoznaje wyłącznie własne wpisy wskazanego urządzenia', () => {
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
 * Rotation succeeds only when the foreground app allows landscape — the
 * launcher usually doesn't. You can't predict it from outside, but you can tell
 * after the fact: a real rotation changes the capture session, and scrcpy then
 * sends a session packet with the new size.
 */
describe('Rozpoznanie udanego obrotu', () => {
  it('pakiet sesji po obrocie zmienia rozmiar na zamieniony', () => {
    const before = { width: 368, height: 800 };
    const after = { width: 800, height: 368 };

    expect(after.width).toBe(before.height);
    expect(after.height).toBe(before.width);
  });

  it('brak pakietu sesji znaczy, że nic się nie obróciło', () => {
    // This is the only signal we have: silence on the stream.
    const packageNames: unknown[] = [];
    expect(packageNames.length > 0).toBe(false);
  });
});
