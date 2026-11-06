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
 * not Google's TalkBack — hard-coding the latter ended in a write pointing at a
 * nonexistent package.
 */
describe('Wykrywanie usługi TalkBacka', () => {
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

  it('znajduje wariant producenta', () => {
    expect(findTalkbackService(DUMP)).toBe(
      'com.samsung.android.accessibility.talkback/com.samsung.android.marvin.talkback.TalkBackService'
    );
  });

  it('pomija linie opisowe', () => {
    // The listing mixes component names with "priority=... isDefault=..." lines,
    // which can also be long.
    expect(findTalkbackService('  priority=0 talkback match=0x1\n')).toBeNull();
  });

  it('zwraca null, gdy czytnika nie ma', () => {
    expect(findTalkbackService('2 services found:\n  com.example/.Service\n')).toBeNull();
  });

  it('ma wartość zapasową dla starszych Androidów', () => {
    // An older system doesn't know `pm query-services`; better to try a known
    // name than do nothing.
    expect(talkbackServiceOrFallback('')).toContain('TalkBackService');
  });
});

describe('Lista włączonych usług dostępności', () => {
  const TB = 'com.samsung.android.accessibility.talkback/com.samsung.android.marvin.talkback.TalkBackService';
  const OTHER = 'com.example.tester/.MojaUsluga';

  it('dopisuje usługę do pustej listy', () => {
    expect(nextEnabledServices('null', TB, true)).toBe(TB);
  });

  it('nie dubluje już włączonej usługi', () => {
    expect(nextEnabledServices(TB, TB, true)).toBe(TB);
  });

  it('zachowuje cudze usługi przy włączaniu', () => {
    // Someone may have enabled their own test service; the reader toggle has no
    // business disabling it.
    expect(nextEnabledServices(OTHER, TB, true)).toBe(`${OTHER}:${TB}`);
  });

  it('zachowuje cudze usługi przy wyłączaniu', () => {
    expect(nextEnabledServices(`${OTHER}:${TB}`, TB, false)).toBe(OTHER);
  });

  it('zwraca dosłowne null, gdy nic nie zostaje', () => {
    // Android expects the string "null"; an empty string leaves the setting in a
    // state where the next read returns something other than what we wrote.
    expect(nextEnabledServices(TB, TB, false)).toBe('null');
  });

  it('radzi sobie z odczytem zwracającym puste linie', () => {
    expect(nextEnabledServices('  \n', TB, true)).toBe(TB);
  });
});

describe('Stan czytnika', () => {
  it('działa tylko przy włączonej dostępności', () => {
    // Being on the list isn't enough — as long as accessibility_enabled is zero,
    // the service doesn't start. That was the bug.
    expect(isTalkbackRunning('...talkback...', '1')).toBe(true);
    expect(isTalkbackRunning('...talkback...', '0')).toBe(false);
    expect(isTalkbackRunning('null', '1')).toBe(false);
  });
});

describe('Silnik mowy', () => {
  const DUMP = `2 services found:
  Service #0:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false
    com.samsung.SMT/.SamsungTTSService
  Service #1:
    priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=false
    com.google.android.tts/com.google.android.apps.speech.tts.googletts.service.GoogleTtsService
`;

  it('rozpoznaje brak wskazanego silnika', () => {
    // Android returns a literal "null" here, not an empty string.
    expect(needsTtsEngine('null')).toBe(true);
    expect(needsTtsEngine('  ')).toBe(true);
    expect(needsTtsEngine('com.google.android.tts')).toBe(false);
  });

  it('wybiera silnik Google przed wariantem producenta', () => {
    // Google has a full set of voices, Polish included, and behaves the same on
    // every phone.
    expect(pickTtsEngine(DUMP)).toBe('com.google.android.tts');
  });

  it('bierze nazwę pakietu, nie całą nazwę komponentu', () => {
    // `tts_default_synth` takes a package; a component gets written without an
    // error and doesn't work.
    expect(pickTtsEngine(DUMP)).not.toContain('/');
  });

  it('bierze cokolwiek, gdy Google nie ma', () => {
    expect(pickTtsEngine('  com.samsung.SMT/.SamsungTTSService\n')).toBe('com.samsung.SMT');
  });

  it('zwraca null, gdy nie ma żadnego silnika', () => {
    expect(pickTtsEngine('0 services found:\n')).toBeNull();
  });
});

/**
 * The remaining accessibility settings.
 *
 * The set is taken from what EN 301 549 / WCAG 2.2 requires on a phone:
 * magnification, display size, bold text, dimming, captions, mono audio, and
 * reaction times. All keys checked on a farm phone — they exist and can be
 * written.
 */
describe('Pozostałe ustawienia dostępności', () => {
  it('czyta siedem wartości po numerze wiersza', () => {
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

  it('nieustawiony klucz to nie to samo co wyłączony czas', () => {
    // For toggles, an absent value stands in for "off", but a time must not be
    // invented: `null` should stay `null`, because the system value applies then,
    // which we don't know from here.
    const result = parseExtra(['null', 'null', 'null', 'null', 'null', 'null', 'null', 'null'].join('\n'));
    expect(result.magnification).toBe(false);
    expect(result.boldText).toBe(false);
    expect(result.longPressTimeout).toBeNull();
    expect(result.interactionTimeout).toBeNull();
    // Factor with nothing saved is 2× — same as in Android, not zero.
    expect(result.magnificationScale).toBe(2);
  });

  it('pogrubienie zapisuje wagę czcionki, nie jedynkę', () => {
    expect(extraSettingsCommands({ boldText: true })).toEqual([
      'settings put secure font_weight_adjustment 300',
    ]);
    expect(extraSettingsCommands({ boldText: false })).toEqual([
      'settings put secure font_weight_adjustment 0',
    ]);
  });

  it('czas bez wartości kasuje nadpisanie zamiast wpisywać liczbę', () => {
    expect(extraSettingsCommands({ longPressTimeout: null })).toEqual([
      'settings delete secure long_press_timeout',
    ]);
    expect(extraSettingsCommands({ interactionTimeout: 60000 })).toEqual([
      'settings put secure accessibility_interactive_ui_timeout_ms 60000',
    ]);
  });

  it('krotność zapisuje jako liczbę zmiennoprzecinkową', () => {
    // Checked on a farm phone: this is the only part of magnification that can be
    // set remotely — the gesture itself can't be sent.
    expect(extraSettingsCommands({ magnificationScale: 4 })).toEqual([
      'settings put secure accessibility_display_magnification_scale 4.0',
    ]);
  });

  it('nie rusza tego, o co nikt nie prosił', () => {
    // The tab sends one field at a time; the rest must not get zeroed along the way.
    expect(extraSettingsCommands({ magnification: true })).toEqual([
      'settings put secure accessibility_display_magnification_enabled 1',
    ]);
    expect(extraSettingsCommands({})).toEqual([]);
  });

  it('rozróżnia gęstość fabryczną od nadpisanej', () => {
    // Reading the first number always gave the factory value, so the UI didn't
    // know that the display size is currently changed.
    expect(parseDensity('Physical density: 450\nOverride density: 380')).toEqual({
      physical: 450,
      overridden: 380,
    });
    expect(parseDensity('Physical density: 450')).toEqual({ physical: 450, overridden: null });
  });
});
