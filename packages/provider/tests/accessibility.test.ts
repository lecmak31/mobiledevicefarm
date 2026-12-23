import { describe, it, expect } from 'vitest';
import {
  findTalkbackService,
  talkbackServiceOrFallback,
  nextEnabledServices,
  isTalkbackRunning,
  needsTtsEngine,
  pickTtsEngine,
  parseExtra,
  extraSettingsCommands,
  parseDensity,
} from '../src/android/accessibility.js';

/**
 * Screen reader.
 *
 * Listings transcribed from farm phones: both Samsungs have the vendor variant,
 * not Google's TalkBack - hard-coding the latter ended in a write pointing at a
 * nonexistent package.
 */
describe('Detecting the TalkBack service', () => {
  const DUMP = `7 services found:
  Service #0:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false
    com.google.android.apps.accessibility.voiceaccess/.JustSpeakService
  Service #1:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false
    com.microsoft.appmanager/com.microsoft.mmx.screenmirroringsrc.accessibility.ScreenMirroringAccessibilityService
  Service #2:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false
    com.samsung.android.accessibility.talkback/com.samsung.android.marvin.talkback.TalkBackService
`;

  it('finds the vendor variant', () => {
    expect(findTalkbackService(DUMP)).toBe(
      'com.samsung.android.accessibility.talkback/com.samsung.android.marvin.talkback.TalkBackService'
    );
  });

  it('skips descriptive lines', () => {
    // The listing mixes component names with "priority=... isDefault=..." lines,
    // which can also be long.
    expect(findTalkbackService('  priority=0 talkback match=0x1\n')).toBeNull();
  });

  it('returns null when there is no screen reader', () => {
    expect(findTalkbackService('2 services found:\n  com.example/.Service\n')).toBeNull();
  });

  it('has a fallback for older Android versions', () => {
    // An older system doesn't know `pm query-services`; better to try a known
    // name than do nothing.
    expect(talkbackServiceOrFallback('')).toContain('TalkBackService');
  });
});

describe('Enabled accessibility services list', () => {
  const TB = 'com.samsung.android.accessibility.talkback/com.samsung.android.marvin.talkback.TalkBackService';
  const OTHER = 'com.example.tester/.MojaUsluga';

  it('adds the service to an empty list', () => {
    expect(nextEnabledServices('null', TB, true)).toBe(TB);
  });

  it('does not duplicate an already enabled service', () => {
    expect(nextEnabledServices(TB, TB, true)).toBe(TB);
  });

  it('keeps other services when enabling', () => {
    // Someone may have enabled their own test service; the reader toggle has no
    // business disabling it.
    expect(nextEnabledServices(OTHER, TB, true)).toBe(`${OTHER}:${TB}`);
  });

  it('keeps other services when disabling', () => {
    expect(nextEnabledServices(`${OTHER}:${TB}`, TB, false)).toBe(OTHER);
  });

  it('returns a literal null when nothing is left', () => {
    // Android expects the string "null"; an empty string leaves the setting in a
    // state where the next read returns something other than what we wrote.
    expect(nextEnabledServices(TB, TB, false)).toBe('null');
  });

  it('copes with a read that returns blank lines', () => {
    expect(nextEnabledServices('  \n', TB, true)).toBe(TB);
  });
});

describe('Screen reader state', () => {
  it('runs only with accessibility enabled', () => {
    // Being on the list isn't enough - as long as accessibility_enabled is zero,
    // the service doesn't start. That was the bug.
    expect(isTalkbackRunning('...talkback...', '1')).toBe(true);
    expect(isTalkbackRunning('...talkback...', '0')).toBe(false);
    expect(isTalkbackRunning('null', '1')).toBe(false);
  });
});

describe('Speech engine', () => {
  const DUMP = `2 services found:
  Service #0:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false
    com.samsung.SMT/.SamsungTTSService
  Service #1:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false
    com.google.android.tts/com.google.android.apps.speech.tts.googletts.service.GoogleTtsService
`;

  it('detects that no engine is set', () => {
    // Android returns a literal "null" here, not an empty string.
    expect(needsTtsEngine('null')).toBe(true);
    expect(needsTtsEngine('  ')).toBe(true);
    expect(needsTtsEngine('com.google.android.tts')).toBe(false);
  });

  it('prefers the Google engine over the vendor variant', () => {
    // Google has a full set of voices, Polish included, and behaves the same on
    // every phone.
    expect(pickTtsEngine(DUMP)).toBe('com.google.android.tts');
  });

  it('takes the package name, not the full component name', () => {
    // `tts_default_synth` takes a package; a component gets written without an
    // error and doesn't work.
    expect(pickTtsEngine(DUMP)).not.toContain('/');
  });

  it('takes anything when Google is absent', () => {
    expect(pickTtsEngine('  com.samsung.SMT/.SamsungTTSService\n')).toBe('com.samsung.SMT');
  });

  it('returns null when there is no engine at all', () => {
    expect(pickTtsEngine('0 services found:\n')).toBeNull();
  });
});

/**
 * The remaining accessibility settings.
 *
 * The set is taken from what EN 301 549 / WCAG 2.2 requires on a phone:
 * magnification, display size, bold text, dimming, captions, mono audio, and
 * reaction times. All keys checked on a farm phone - they exist and can be
 * written.
 */
describe('Other accessibility settings', () => {
  it('reads seven values by line number', () => {
    const cmdOutput = ['1', '300', '1', '0', '1500', 'null', '1', '4.0'].join('\n');
    expect(parseExtra(cmdOutput)).toEqual({
      magnification: true,
      boldText: true,
      extraDim: true,
      captions: false,
      longPressTimeout: 1500,
      interactionTimeout: null,
      monoAudio: true,
      magnificationScale: 4,
    });
  });

  it('an unset key is not the same as a disabled timeout', () => {
    // For toggles, an absent value stands in for "off", but a time must not be
    // invented: `null` should stay `null`, because the system value applies then,
    // which we don't know from here.
    const result = parseExtra(['null', 'null', 'null', 'null', 'null', 'null', 'null', 'null'].join('\n'));
    expect(result.magnification).toBe(false);
    expect(result.boldText).toBe(false);
    expect(result.longPressTimeout).toBeNull();
    expect(result.interactionTimeout).toBeNull();
    // Factor with nothing saved is 2× - same as in Android, not zero.
    expect(result.magnificationScale).toBe(2);
  });

  it('bold text writes a font weight, not a one', () => {
    expect(extraSettingsCommands({ boldText: true })).toEqual([
      'settings put secure font_weight_adjustment 300',
    ]);
    expect(extraSettingsCommands({ boldText: false })).toEqual([
      'settings put secure font_weight_adjustment 0',
    ]);
  });

  it('a timeout without a value deletes the override instead of writing a number', () => {
    expect(extraSettingsCommands({ longPressTimeout: null })).toEqual([
      'settings delete secure long_press_timeout',
    ]);
    expect(extraSettingsCommands({ interactionTimeout: 60000 })).toEqual([
      'settings put secure accessibility_interactive_ui_timeout_ms 60000',
    ]);
  });

  it('writes the magnification factor as a float', () => {
    // Checked on a farm phone: this is the only part of magnification that can be
    // set remotely - the gesture itself can't be sent.
    expect(extraSettingsCommands({ magnificationScale: 4 })).toEqual([
      'settings put secure accessibility_display_magnification_scale 4.0',
    ]);
  });

  it('leaves untouched what nobody asked for', () => {
    // The tab sends one field at a time; the rest must not get zeroed along the way.
    expect(extraSettingsCommands({ magnification: true })).toEqual([
      'settings put secure accessibility_display_magnification_enabled 1',
    ]);
    expect(extraSettingsCommands({})).toEqual([]);
  });

  it('distinguishes factory density from the overridden one', () => {
    // Reading the first number always gave the factory value, so the UI didn't
    // know that the display size is currently changed.
    expect(parseDensity('Physical density: 450\nOverride density: 380')).toEqual({
      physical: 450,
      overridden: 380,
    });
    expect(parseDensity('Physical density: 450')).toEqual({ physical: 450, overridden: null });
  });
});
