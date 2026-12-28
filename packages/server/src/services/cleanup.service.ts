import { getSetting } from './settings.service.js';
import { env } from '../config/env.js';
import { deviceUrl } from '../provider-url.js';

/**
 * Device cleanup between sessions.
 *
 * The server doesn't talk to the device directly — it only decides when to
 * clean up and remembers a snapshot of the state at acquisition. All the work
 * on the device is done by the provider.
 *
 * None of these operations may break device acquisition or release: when the
 * provider doesn't respond, the user must still be able to hand the phone back.
 * That's why these functions return null instead of throwing.
 */

export interface CleanupReport {
  uninstalled: string[];
  failed: { pkg: string; error: string }[];
  clipboardCleared: boolean;
  returnedHome: boolean;
  /** Whether media playback was successfully stopped. */
  mediaPaused: boolean;
  /** Apps force-stopped, by package name. */
  stopped: string[];
  durationMs: number;
}

const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Snapshot of packages at device acquisition — the reference point for
 * cleanup. null means the snapshot couldn't be taken; in that case release
 * removes nothing, since what was added during the session is unknown.
 */
export async function capturePackageBaseline(
  serial: string
): Promise<string[] | null> {
  if (!env.DEVICE_CLEANUP_ENABLED) return null;

  try {
    const res = await fetch(
      `${deviceUrl(env.PROVIDER_API_URL, serial)}/packages`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    if (!res.ok) return null;

    const body = (await res.json()) as { packages?: string[] };
    return Array.isArray(body.packages) ? body.packages : null;
  } catch {
    return null;
  }
}

/**
 * Restores the device to its snapshot state. A missing snapshot (null)
 * deliberately skips cleanup — removing "everything non-system" would wipe
 * apps installed permanently by an admin.
 */
export async function runDeviceCleanup(
  serial: string,
  baseline: string[] | null
): Promise<CleanupReport | null> {
  if (!env.DEVICE_CLEANUP_ENABLED) return null;

  // A missing snapshot disables only uninstalling — the phone should still go
  // quiet and close its apps, since that doesn't depend on the package list.

  /**
   * Allow-list of apps that cleanup doesn't close.
   *
   * A farm setting, because it depends on the specific rack: some phones
   * deliberately run tools or apps with a logged-in account for a test
   * scenario. The read must not break cleanup — without the list we close
   * according to the built-in rules alone.
   */
  const [keepRunning, keepInstalled] = await Promise.all([
    getSetting('cleanup.keepRunning').catch(() => []),
    // A separate list: "don't uninstall", independent of "don't close".
    getSetting('cleanup.keepInstalled').catch(() => []),
  ]);

  try {
    const res = await fetch(
      `${deviceUrl(env.PROVIDER_API_URL, serial)}/cleanup`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ baseline: baseline ?? null, keepRunning, keepInstalled }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
    );
    if (!res.ok) return null;

    const body = (await res.json()) as { report?: CleanupReport };
    return body.report ?? null;
  } catch {
    return null;
  }
}

/**
 * Accessibility settings remembered at device acquisition.
 *
 * The accessibility tab changes things that persist on the phone after a
 * session ends: the screen reader, font scale, display density, color
 * inversion. The next person would get a talking phone with enlarged text and
 * no way to know why.
 *
 * We remember the pre-session state and restore it on release — just like with
 * packages. We don't set "Android defaults", because some of these settings
 * are deliberate: a phone for contrast testing has them on permanently, and
 * not for the farm to wipe.
 */
export interface AccessibilityState {
  fontScale: number;
  /** The effective density — overridden if someone changed the display size. */
  density: number;
  /** The phone's factory density; `wm density reset` returns to it. */
  physicalDensity?: number;
  densityOverridden?: boolean;
  magnification?: boolean;
  /** Magnification factor; 2× is the Android default. */
  magnificationScale?: number;
  boldText?: boolean;
  extraDim?: boolean;
  captions?: boolean;
  monoAudio?: boolean;
  longPressTimeout?: number | null;
  interactionTimeout?: number | null;
  colorInversion: boolean;
  highContrast: boolean;
  animationsDisabled: boolean;
  daltonizer: number;
  darkMode: boolean;
  talkback: boolean;
  /** Auto-rotate; rotating the screen from the preview must turn it off to work. */
  autoRotate: boolean;
}

/**
 * The state a phone should be in for the next person.
 *
 * Not "as we found it" — one whose meaning is known. The acquisition snapshot
 * seemed more honest, but it cements grime permanently: if someone left
 * inversion on (or their session died), the next person got it in the snapshot
 * as the "inherited state", and every release armed it again — even after a
 * person deliberately turned it off. Measured on the live farm: a session
 * baseline had `colorInversion: true`, so turning it off and handing the phone
 * back kept returning to inversion on, over and over.
 */
export const CLEAN_ACCESSIBILITY = {
  fontScale: 1,
  colorInversion: false,
  highContrast: false,
  animationsDisabled: false,
  daltonizer: -1,
  talkback: false,
  magnification: false,
  magnificationScale: 2,
  boldText: false,
  extraDim: false,
  captions: false,
  monoAudio: false,
  // Timeouts revert to "no override", not a guessed number: the phone should
  // leave a session as if nobody had touched these keys.
  longPressTimeout: null,
  interactionTimeout: null,
  // Display size reverts to factory. Restoring the number from the snapshot
  // would carry someone else's override into the next sessions.
  densityOverridden: false,
} as const;

/**
 * What we bring the phone down to on release.
 *
 * Accessibility features go to their defaults, along with display size. Dark
 * mode and auto-rotate return to the inherited state, because they aren't
 * accessibility features but phone preferences nobody asked us to wipe — and
 * a rotation lock should only be undone after rotating from the preview.
 * Without a snapshot we at least clean up what we can name.
 */
export function targetAccessibilityState(
  baseline: AccessibilityState | null
): Partial<AccessibilityState> {
  return {
    ...CLEAN_ACCESSIBILITY,
    ...(baseline ? { darkMode: baseline.darkMode, autoRotate: baseline.autoRotate } : {}),
  };
}

/** Which settings differ from the target — only those are worth touching. */
export function accessibilityDiff(
  baseline: Partial<AccessibilityState>,
  current: AccessibilityState
): Partial<AccessibilityState> {
  const diff: Partial<AccessibilityState> = {};

  for (const key of Object.keys(baseline) as (keyof AccessibilityState)[]) {
    if (baseline[key] === undefined) continue;
    if (key === 'fontScale') {
      // Font scale is a float; a direct comparison can report a difference
      // between 1.0 and 0.9999999.
      if (Math.abs((baseline.fontScale as number) - current.fontScale) > 0.001) {
        diff.fontScale = baseline.fontScale;
      }
      continue;
    }
    if (baseline[key] !== current[key]) {
      (diff as Record<string, unknown>)[key] = baseline[key];
    }
  }

  return diff;
}

export async function captureAccessibilityBaseline(
  serial: string
): Promise<AccessibilityState | null> {
  if (!env.DEVICE_CLEANUP_ENABLED) return null;

  try {
    const res = await fetch(
      `${deviceUrl(env.PROVIDER_API_URL, serial)}/accessibility`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    if (!res.ok) return null;
    return (await res.json()) as AccessibilityState;
  } catch {
    return null;
  }
}

/**
 * Brings accessibility settings to the state the phone should be handed back in.
 *
 * Returns the names of the settings touched — an empty list means nothing
 * needed changing, and null means it couldn't be checked. Like the rest of
 * cleanup: a failure must not block handing the phone back. Works without an
 * acquisition snapshot too, since the target doesn't depend on what the phone
 * came in with.
 */
export async function restoreAccessibility(
  serial: string,
  baseline: AccessibilityState | null
): Promise<string[] | null> {
  if (!env.DEVICE_CLEANUP_ENABLED) return null;

  try {
    const current = await captureAccessibilityBaseline(serial);
    if (!current) return null;

    const diff = accessibilityDiff(targetAccessibilityState(baseline), current);
    const changed = Object.keys(diff);
    if (changed.length === 0) return [];

    await fetch(`${deviceUrl(env.PROVIDER_API_URL, serial)}/accessibility`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(diff),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    return changed;
  } catch {
    return null;
  }
}
