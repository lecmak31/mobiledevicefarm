/**
 * Turning the screen reader on and off.
 *
 * We used to hard-code Google's TalkBack service. On the farm's Samsungs the
 * vendor variant is installed (`com.samsung.android.accessibility.talkback`), so
 * the write pointed at a package not on the phone — Android accepted the value
 * and nothing happened. So we detect the service on the device instead of
 * guessing.
 *
 * The second reason: the service list alone isn't enough — as long as
 * `accessibility_enabled` stays zero, none of them start.
 */

/** Command listing every accessibility service installed on the phone. */
export const QUERY_SERVICES_CMD =
  'pm query-services --brief -a android.accessibilityservice.AccessibilityService';

/**
 * Known service names — used when `pm query-services` fails
 * (older Androids don't know this command).
 */
const FALLBACK_SERVICES = [
  'com.samsung.android.accessibility.talkback/com.samsung.android.marvin.talkback.TalkBackService',
  'com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService',
];

/** Picks the TalkBack service out of `pm query-services` output. */
export function findTalkbackService(queryOutput: string): string | null {
  const line = queryOutput
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.includes('/') && !l.includes(' ') && l.toLowerCase().includes('talkback'));

  return line ?? null;
}

/** The TalkBack service, or the fallback when detection found nothing. */
export function talkbackServiceOrFallback(queryOutput: string): string {
  return findTalkbackService(queryOutput) ?? FALLBACK_SERVICES[0];
}

/**
 * The new contents of `enabled_accessibility_services`.
 *
 * The list is sometimes non-empty for other reasons — someone may have enabled
 * their own test service. We add and remove a single entry instead of overwriting
 * the whole thing, so the reader toggle doesn't disable other people's tools
 * along the way.
 */
export function nextEnabledServices(
  current: string,
  component: string,
  enable: boolean
): string {
  const present = current
    .trim()
    .split(':')
    .map((s) => s.trim())
    .filter((s) => s && s.toLowerCase() !== 'null');

  const rest = present.filter((s) => s !== component);
  const freshItems = enable ? [...rest, component] : rest;

  // Android expects a literal "null", not an empty string.
  return freshItems.length > 0 ? freshItems.join(':') : 'null';
}

/** Whether the reader is actually running: must be listed and have accessibility enabled. */
export function isTalkbackRunning(services: string, enabledFlag: string): boolean {
  return services.toLowerCase().includes('talkback') && enabledFlag.trim() === '1';
}

/**
 * Speech engine.
 *
 * A screen reader with no engine set starts up and takes over touch but stays
 * silent — the phone then looks frozen, because a single tap stops opening things
 * and nothing explains why. Measured on SM-A346B: with no engine the audio stream
 * carries 3 bytes per packet (silence), 178 bytes once set.
 *
 * Fresh phones can have `tts_default_synth` empty even though an engine is
 * installed: the default is set only on first entering the speech settings.
 */

export const QUERY_TTS_CMD =
  'pm query-services --brief -a android.intent.action.TTS_SERVICE';

/** Whether a speech engine must be selected — Android returns a literal "null" here. */
export function needsTtsEngine(current: string): boolean {
  const v = current.trim().toLowerCase();
  return v === '' || v === 'null';
}

/**
 * Picks a speech engine from the service listing.
 *
 * Google before vendor variants: it's predictable and has a full set of voices,
 * Polish included. `tts_default_synth` takes a package name, not the full
 * component name.
 */
export function pickTtsEngine(queryOutput: string): string | null {
  const packageNames = queryOutput
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('/') && !l.includes(' '))
    .map((l) => l.split('/')[0]);

  return packageNames.find((p) => p.startsWith('com.google.')) ?? packageNames[0] ?? null;
}

/**
 * The remaining accessibility settings — the ones the tab couldn't do until now.
 *
 * Read in a single shell call, because each `settings get` is a separate process
 * on the phone (~150 ms) and seven in a row would noticeably delay opening the
 * tab. We identify each result by line number — `settings get` doesn't print the
 * key name but always prints exactly one line.
 */
export const EXTRA_KEYS = [
  ['secure', 'accessibility_display_magnification_enabled'],
  ['secure', 'font_weight_adjustment'],
  ['secure', 'reduce_bright_colors_activated'],
  ['secure', 'accessibility_captioning_enabled'],
  ['secure', 'long_press_timeout'],
  ['secure', 'accessibility_interactive_ui_timeout_ms'],
  ['system', 'master_mono'],
  ['secure', 'accessibility_display_magnification_scale'],
] as const;

export const EXTRA_SETTINGS_CMD = EXTRA_KEYS.map(
  ([namespace, key]) => `settings get ${namespace} ${key}`
).join('; ');

export interface ExtraAccessibility {
  /**
   * Whether the magnification shortcut is armed — read even though the tab
   * doesn't offer it.
   *
   * No toggle, deliberately: the key enables triple-tap recognition, and the
   * gesture itself can't be sent from the preview (the accessibility input filter
   * recognizes it and sees only a real digitizer — writing to `/dev/input/event3`
   * is blocked by SELinux, and One UI accepts neither shortcut targets nor tiles).
   * We read the value because someone may arm magnification on the phone itself,
   * in which case post-session cleanup should turn it off rather than leave it for
   * the next person.
   */
  magnification: boolean;
  boldText: boolean;
  extraDim: boolean;
  captions: boolean;
  monoAudio: boolean;
  /** Long-press milliseconds; `null` means "system default". */
  longPressTimeout: number | null;
  /** Time to react to a message; `null` means "system default". */
  interactionTimeout: number | null;
  /** Magnification factor; 2× is Android's default. */
  magnificationScale: number;
}

/**
 * `null` is not the same as zero.
 *
 * An unset key Android prints as `null`, and then the system value applies, which
 * we don't know from here. For toggles it makes no difference (absent = off), but
 * for the time settings it does: writing a guessed 500 ms there would leave an
 * override on the phone that wasn't there before.
 */
function numberOrNull(row: string | undefined): number | null {
  const t = (row ?? '').trim();
  if (!t || t === 'null') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function parseExtra(cmdOutput: string): ExtraAccessibility {
  const w = cmdOutput.split('\n');
  const flag = (i: number) => numberOrNull(w[i]) === 1;
  return {
    magnification: flag(0),
    // Bold is a weight, not a toggle: Android adds it to the font weight, and the
    // system setting uses 300.
    boldText: (numberOrNull(w[1]) ?? 0) > 0,
    extraDim: flag(2),
    captions: flag(3),
    longPressTimeout: numberOrNull(w[4]),
    interactionTimeout: numberOrNull(w[5]),
    monoAudio: flag(6),
    magnificationScale: numberOrNull(w[7]) ?? DEFAULT_MAGNIFICATION_SCALE,
  };
}

/** Weight added to the font by the system "bold text" setting. */
const BOLD_WEIGHT = 300;

/** Magnification factor when the phone saved nothing — same as in Android. */
export const DEFAULT_MAGNIFICATION_SCALE = 2;

/** Commands that write these settings — only for fields present in the request. */
export function extraSettingsCommands(body: Record<string, unknown>): string[] {
  const cmd: string[] = [];
  const flag = (field: string, namespace: string, key: string) => {
    if (body[field] !== undefined) cmd.push(`settings put ${namespace} ${key} ${body[field] ? 1 : 0}`);
  };
  // A time with no value we delete rather than write a number — see `numberOrNull`.
  const timeSetting = (field: string, key: string) => {
    if (body[field] === undefined) return;
    const v = body[field];
    cmd.push(v === null ? `settings delete secure ${key}` : `settings put secure ${key} ${Number(v)}`);
  };

  flag('magnification', 'secure', 'accessibility_display_magnification_enabled');
  if (body.boldText !== undefined) {
    cmd.push(`settings put secure font_weight_adjustment ${body.boldText ? BOLD_WEIGHT : 0}`);
  }
  flag('extraDim', 'secure', 'reduce_bright_colors_activated');
  flag('captions', 'secure', 'accessibility_captioning_enabled');
  flag('monoAudio', 'system', 'master_mono');
  if (body.magnificationScale !== undefined) {
    cmd.push(
      `settings put secure accessibility_display_magnification_scale ${Number(body.magnificationScale).toFixed(1)}`
    );
  }
  timeSetting('longPressTimeout', 'long_press_timeout');
  timeSetting('interactionTimeout', 'accessibility_interactive_ui_timeout_ms');
  return cmd;
}

/**
 * Physical and overridden density.
 *
 * `wm density` prints one or two lines — the second appears only once someone has
 * changed the density. Reading just the first number (as before) always gave the
 * factory value, so the UI had no way to show that the display size is currently
 * changed.
 */
export function parseDensity(cmdOutput: string): { physical: number; overridden: number | null } {
  const physicalMatch = cmdOutput.match(/Physical density:\s*(\d+)/);
  const overrideMatch = cmdOutput.match(/Override density:\s*(\d+)/);
  return {
    physical: physicalMatch ? parseInt(physicalMatch[1], 10) : parseInt(cmdOutput.match(/(\d+)/)?.[1] ?? '420', 10),
    overridden: overrideMatch ? parseInt(overrideMatch[1], 10) : null,
  };
}
