import { eq, inArray } from 'drizzle-orm';
import { HIDEABLE_NAV_PATHS } from '@mdf/shared';
import { db } from '../db/client.js';
import { appSettings } from '../db/schema.js';

/**
 * Global farm settings.
 *
 * The registry is CLOSED: a key not described here is rejected on save.
 * Settings written loosely from the UI would turn over time into a dump of
 * keys nobody reads and nobody dares delete (since it's unknown whether
 * something still uses them).
 *
 * A missing row means "default value", not "disabled" — so changing a default
 * in code applies to everyone who hasn't overridden it.
 */

export interface SettingDefinition {
  /** Value in effect until someone changes it. */
  default: boolean | number | string | readonly string[];
  type: 'boolean' | 'number' | 'text' | 'enum' | 'enumList' | 'packageList';
  /** Numeric bounds — the UI and the API check the same thing. */
  min?: number;
  max?: number;
  /** Allowed list items, or the allowed values of a single choice. */
  values?: readonly string[];
  /** Max text length — enforced server-side, not only in the form. */
  maxLength?: number;
}

export const SETTINGS = {
  /**
   * Collect logcat for the duration of a session. Compressed it costs ~2 GB
   * per month across ten devices, so it's on by default — and can be turned
   * off from the UI if log contents turn out to be sensitive.
   */
  'artifacts.logcat.enabled': { default: true, type: 'boolean' },

  /**
   * Automatically catch crashes (crash/ANR) during a session → a separate
   * artifact. Android: from logcat signatures (requires logcat enabled). iOS:
   * crash reports from the phone (go-ios). On by default — it directly helps
   * with bug reports.
   */
  'artifacts.crash.enabled': { default: true, type: 'boolean' },

  /**
   * SMS/OTP reader (Android). OFF by default — it reads message contents from
   * the SIM in the phone, so it's enabled deliberately, for farms with a test
   * SIM. Unblocks reading 2FA codes in remote testing (the tester can't see
   * the physical screen). Read-only; injecting an SMS isn't possible without
   * root.
   */
  'sms.reader.enabled': { default: false, type: 'boolean' },

  /**
   * Session action log: what the human clicked, typed, and scrolled.
   *
   * OFF by default, unlike logcat — the log carries typed text, so it's
   * enabled deliberately, and the tester should know the session is being
   * recorded. Details: `notes/en/session-recording.md`.
   */
  'artifacts.actions.enabled': { default: false, type: 'boolean' },

  /**
   * Redact text typed into password fields in the action log.
   *
   * OFF by default — a test farm is meant to see everything typed. Redaction
   * is fail-safe (hides text until it confirms the field is ordinary), so it's
   * worth enabling in a shared environment. Note: it does not cover on-screen
   * PIN keypads — those are plain digit buttons, not password fields. See
   * `notes/en/session-recording-plan.md`.
   */
  'artifacts.actions.redactPasswords': { default: false, type: 'boolean' },

  /**
   * After how many days to delete artifacts. Without retention every run ends
   * with a full disk, just more slowly.
   */
  'artifacts.retentionDays': { default: 14, type: 'number', min: 1, max: 365 },

  /**
   * Upper bound on screen recording length, in minutes.
   *
   * The actual limit is the smaller of two values: this one and what the phone
   * itself allows. Android up to version 13 hard-rejects anything over three
   * minutes, so on older devices this setting changes nothing.
   */
  'recording.maxMinutes': { default: 3, type: 'number', min: 1, max: 30 },

  /**
   * Message on the login screen and under the header — planned maintenance,
   * outages, announcements.
   *
   * Three keys instead of one object, because the registry is flat and
   * type-checks per key. A separate toggle so the text can be prepared ahead
   * of time and switched on at the right moment, then dimmed after the outage
   * without deleting the text.
   */
  /**
   * Whether anyone who can reach the farm may create their own account.
   *
   * On by default, because a farm makes sense when someone gets an address,
   * comes in, and uses it. But "open signup" and "farm on the local network"
   * are one and the same protection — i.e. none — once the network changes:
   * a different segment, a port opened through the firewall, a VPN for a
   * contractor. Then an unknown person creates an account, and that account
   * has ADB access to the phones.
   *
   * The toggle is the answer without a code change: open while onboarding the
   * team, closed once everyone has an account.
   */
  'auth.signup.enabled': { default: true, type: 'boolean' },

  /**
   * Custom label for the identifier field on the login and signup screens.
   *
   * Empty = the built-in, localized name ("Nazwa"/"Name") — i.e. as before.
   * This is ONLY a label: underneath it's still `user.name` with its rules
   * (uniqueness, no spaces, length). Exposed publicly (the login form is
   * pre-auth), so it rides through `/public/info`.
   */
  'auth.identifierLabel': { default: '', type: 'text', maxLength: 40 },

  'announcement.enabled': { default: false, type: 'boolean' },
  'announcement.text': { default: '', type: 'text', maxLength: 500 },
  /**
   * The message level only controls the color and whether it can be dismissed.
   * `critical` stays on screen — a planned shutdown in ten minutes shouldn't be
   * dismissible with one click and forgotten.
   */
  'announcement.level': {
    default: 'info',
    type: 'enum',
    values: ['info', 'warning', 'critical'],
  },

  /**
   * Tabs hidden in the navigation bar. Empty list by default, i.e. everything
   * visible — a farm that doesn't use bookings needn't stare at a tab nobody
   * opens.
   *
   * We store the list of HIDDEN tabs, not visible ones: a new tab then appears
   * for everyone on its own, instead of waiting for every admin to enable it.
   *
   * This is UI tidiness, not access control — that's what permissions are for.
   */
  'nav.hidden': { default: [], type: 'enumList', values: HIDEABLE_NAV_PATHS },

  /**
   * Apps pinned to the top of the list on the control screen — the ones opened
   * most often, so they don't have to be hunted for in the full phone list.
   *
   * Empty by default (phone's own order). Matched by package PREFIX, so one
   * entry catches a variant and its descendants. This is a deployment-specific
   * convenience — hence a setting, not a value in code.
   */
  'apps.pinned': { default: [], type: 'packageList' },

  /**
   * Default address in the "Open URL" field on the control screen. Usually an
   * internal portal with test builds. Empty = the field starts empty. This is
   * a deployment-specific address, so a setting, not a value in code.
   */
  'apps.openUrlDefault': { default: '', type: 'text', maxLength: 2048 },

  /**
   * Apps that post-session cleanup does NOT close.
   *
   * Releasing a device closes the apps the tester opened — otherwise a video
   * started during the session keeps playing after the phone is handed back
   * (measured: `KEYCODE_HOME` shows the home screen while the audio player
   * keeps running). Some phones, however, deliberately run tools or apps with
   * a logged-in account for a test scenario — closing those would break the
   * prepared hardware, so the admin lists them here.
   *
   * The home screen, keyboard, and parts of the system are always protected,
   * with no entry needed.
   */
  'cleanup.keepRunning': { default: [], type: 'packageList' },

  /**
   * Apps NOT to uninstall, even though they were installed during a session.
   *
   * Separate from `keepRunning` (which is "don't close"): this is "don't
   * remove". By default cleanup deletes everything added relative to the
   * snapshot taken at acquisition — this list exempts the named packages from
   * that deletion, so a build prepared during the session survives release.
   */
  'cleanup.keepInstalled': { default: [], type: 'packageList' },

  /**
   * Farm health alerts.
   *
   * The thresholds are a setting, not a constant in code: a farm on a desk and
   * a farm in a server rack run at different temperatures, and a phone on
   * constant charge tolerates a low battery level differently.
   */
  'alerts.enabled': { default: true, type: 'boolean' },

  /** After how many minutes without a signal to consider a phone lost. */
  'alerts.offlineMinutes': { default: 5, type: 'number', min: 1, max: 120 },

  /** Below what battery percentage to warn. */
  'alerts.batteryPercent': { default: 20, type: 'number', min: 0, max: 100 },

  /**
   * Above how many degrees to warn. 45°C is the threshold at which Android
   * starts throttling performance — timings in tests then start to lie.
   */
  'alerts.temperatureC': { default: 45, type: 'number', min: 30, max: 70 },

  /**
   * After how many hours to report a session as forgotten. The idle timeout
   * closes empty sessions, but someone clicking once an hour can hold a phone
   * all day without realizing it.
   */
  'alerts.sessionHours': { default: 8, type: 'number', min: 1, max: 48 },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue = boolean | number | string | string[];

/**
 * Whether a value matches its definition.
 *
 * Checked in three places — reading a single setting, reading the whole set,
 * and saving — so the rule lives in one spot.
 */
function matchesType(value: unknown, def: SettingDefinition): boolean {
  if (def.type === 'enumList') {
    return (
      Array.isArray(value) &&
      value.every((v) => typeof v === 'string' && def.values?.includes(v))
    );
  }
  if (def.type === 'packageList') {
    return Array.isArray(value) && value.every((v) => typeof v === 'string' && EXPECTED_PACKAGE.test(v));
  }
  // `text` and `enum` are the same JavaScript type, so the registry's type name
  // won't work as a typeof name — without this, a saved message would be
  // rejected on read and the default would come back instead.
  if (def.type === 'text') return typeof value === 'string';
  if (def.type === 'enum') return typeof value === 'string' && !!def.values?.includes(value);
  return typeof value === def.type;
}

export function isSettingKey(key: string): key is SettingKey {
  return key in SETTINGS;
}

/**
 * Read a single setting. A value outside its type (e.g. after a manual edit in
 * the DB) is ignored in favor of the default — a setting should always return
 * something sensible rather than blow up the caller.
 */
export async function getSetting<K extends SettingKey>(
  key: K
): Promise<SettingValue> {
  const def = SETTINGS[key];
  const [row] = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .limit(1);

  if (!row) return def.default as SettingValue;
  return matchesType(row.value, def)
    ? (row.value as SettingValue)
    : (def.default as SettingValue);
}

/** The full set of settings with defaults applied — for the UI. */
export async function getAllSettings(): Promise<Record<SettingKey, SettingValue>> {
  const keys = Object.keys(SETTINGS) as SettingKey[];
  const rows = await db
    .select({ key: appSettings.key, value: appSettings.value })
    .from(appSettings)
    .where(inArray(appSettings.key, keys));

  const stored = new Map(rows.map((r) => [r.key, r.value]));
  const result = {} as Record<SettingKey, SettingValue>;

  for (const key of keys) {
    const def = SETTINGS[key];
    const value = stored.get(key);
    result[key] = matchesType(value, def)
      ? (value as SettingValue)
      : (def.default as SettingValue);
  }
  return result;
}

export class InvalidSettingError extends Error {}

/**
 * Android package name: letter/digit segments separated by dots.
 *
 * We check the shape because this list goes straight to `am force-stop` on the
 * phone — an entry with a quote or a semicolon must not get through.
 */
const EXPECTED_PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

/** Validates a value against its definition; returns the rejection reason, or null. */
export function validateSetting(key: SettingKey, value: unknown): string | null {
  const def: SettingDefinition = SETTINGS[key];

  if (def.type === 'text') {
    if (typeof value !== 'string') return `${key}: oczekiwano tekstu`;
    if (def.maxLength !== undefined && value.length > def.maxLength) {
      return `${key}: najwyżej ${def.maxLength} znaków`;
    }
    return null;
  }

  if (def.type === 'enum') {
    if (typeof value !== 'string' || !def.values?.includes(value)) {
      return `${key}: nieznana wartość ${String(value)}`;
    }
    return null;
  }

  if (def.type === 'enumList') {
    if (!Array.isArray(value)) return `${key}: oczekiwano listy`;
    const unknown = value.find(
      (v) => typeof v !== 'string' || !def.values?.includes(v)
    );
    if (unknown !== undefined) return `${key}: nieznana pozycja ${String(unknown)}`;
    return null;
  }

  if (def.type === 'packageList') {
    if (!Array.isArray(value)) return `${key}: oczekiwano listy`;
    const bad = value.find((v) => typeof v !== 'string' || !EXPECTED_PACKAGE.test(v));
    if (bad !== undefined) return `${key}: nieprawidłowa nazwa pakietu ${String(bad)}`;
    return null;
  }

  if (typeof value !== def.type) {
    return `${key}: oczekiwano typu ${def.type}`;
  }
  if (def.type === 'number') {
    const n = value as number;
    if (!Number.isFinite(n)) return `${key}: nieprawidłowa liczba`;
    if (def.min !== undefined && n < def.min) return `${key}: minimum to ${def.min}`;
    if (def.max !== undefined && n > def.max) return `${key}: maksimum to ${def.max}`;
  }
  return null;
}

export async function setSetting(
  key: SettingKey,
  value: SettingValue,
  updatedBy: string
): Promise<void> {
  const reason = validateSetting(key, value);
  if (reason) throw new InvalidSettingError(reason);

  // Back to the default = no row, so a default changed in code still reaches
  // this farm (a stored copy of the old default would pin it).
  if (JSON.stringify(value) === JSON.stringify(SETTINGS[key].default)) {
    await db.delete(appSettings).where(eq(appSettings.key, key));
    return;
  }

  await db
    .insert(appSettings)
    .values({ key, value, updatedBy, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedBy, updatedAt: new Date() },
    });
}
