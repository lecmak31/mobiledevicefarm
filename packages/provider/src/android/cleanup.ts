import type { DeviceTracker } from '../tracker.js';
import { executeShell } from './shell.js';
import { uninstallPackage } from './install.js';

/**
 * Device cleanup after a session.
 *
 * The device returns to the pool in the state it was found: apps installed
 * during the session are uninstalled, the clipboard cleared, the screen back on
 * the home launcher. Without this the next team gets a phone with someone
 * else's app and data, and their tests fail for reasons they can't tie to their
 * own change.
 *
 * The approach is differential, not "factory reset": we snapshot the package
 * list when the device is claimed and, on release, remove only what was added.
 * Apps installed permanently by an admin stay.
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

/**
 * Packages we never force-stop — regardless of farm settings.
 *
 * These aren't a tester's apps, they're parts of the phone. Killing the
 * keyboard or launcher would leave the device in a state where the next person
 * can't do anything, and the farm has no way to fix it remotely.
 */
const UNTOUCHABLE = new Set([
  'android',
  'com.android.systemui',
  'com.android.phone',
  'com.android.server.telecom',
]);

/** A report error should be human-readable, not an object dump. */
const description = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/**
 * Packages from the recent-apps list.
 *
 * `dumpsys activity recents` is the only place that says what a human actually
 * OPENED — the process list also shows everything Android starts on its own.
 *
 * A task is described sometimes as `baseIntent=`, sometimes as `intent=`
 * (depending on whether the app was launched from the launcher or via a link),
 * so we take `cmp=` from both — reading only `baseIntent` once let a
 * link-opened YouTube slip through, exactly the case this was built for. We
 * skip the `A=` field, since it can be a task-affinity name rather than a
 * package (e.g. `A=10095:android.task.camera`).
 */
export function packagesFromRecents(capture: string): string[] {
  const found = new Set<string>();
  for (const matched of capture.matchAll(
    /(?:baseIntent|intent)=[^\n]*?cmp=([A-Za-z0-9_.]+)\//g
  )) {
    found.add(matched[1]);
  }
  return [...found].sort();
}

/**
 * Which of the open apps may be force-stopped.
 *
 * The allowlist is a farm setting: some phones deliberately run apps (the
 * agent, a company tool, an app with an account logged in for a test scenario)
 * whose closing would break the prepared hardware.
 */
export function toStop(
  fromRecent: string[],
  allowlist: string[],
  systemApps: string[]
): string[] {
  const protectedApps = new Set([...UNTOUCHABLE, ...allowlist, ...systemApps]);
  return fromRecent.filter((pkg) => !protectedApps.has(pkg));
}

/**
 * Packages to uninstall: added during the session (absent from the claim-time
 * snapshot) and not on the "don't remove" allowlist. Without a snapshot
 * (`baseline === null`) we remove nothing — we don't know what was added, and
 * deleting "everything not on the list" would wipe apps installed permanently
 * by an admin.
 */
export function toUninstall(
  current: string[],
  baseline: string[] | null,
  keepInstalled: string[]
): string[] {
  if (baseline === null) return [];
  const known = new Set(baseline);
  const kept = new Set(keepInstalled);
  return current.filter((pkg) => !known.has(pkg) && !kept.has(pkg));
}

/**
 * List of user-installed packages (the -3 flag skips system ones). The result
 * is sorted so comparisons between snapshots are stable.
 */
export async function listThirdPartyPackages(
  tracker: DeviceTracker,
  serial: string
): Promise<string[]> {
  const out = await executeShell(tracker, serial, 'pm list packages -3');
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('package:'))
    .map((line) => line.slice('package:'.length).trim())
    .filter(Boolean)
    .sort();
}

/** Launcher package — we ask the phone, since it's named differently on every brand. */
async function homePackage(tracker: DeviceTracker, serial: string): Promise<string> {
  try {
    const out = await executeShell(
      tracker,
      serial,
      'cmd package resolve-activity -a android.intent.action.MAIN -c android.intent.category.HOME'
    );
    return out.match(/packageName=([A-Za-z0-9_.]+)/)?.[1] ?? '';
  } catch {
    return '';
  }
}

/** Active keyboard package — without it the phone is useless. */
async function keyboardPackage(tracker: DeviceTracker, serial: string): Promise<string> {
  try {
    const out = await executeShell(
      tracker,
      serial,
      'settings get secure default_input_method'
    );
    return out.trim().split('/')[0] ?? '';
  } catch {
    return '';
  }
}

/**
 * Restores the device to the state in the `baseline` snapshot.
 *
 * Each step is independent — one failing doesn't abort the rest, since a
 * partially cleaned device beats one not cleaned at all. The report says what
 * was actually done.
 */
export async function cleanupDevice(
  tracker: DeviceTracker,
  serial: string,
  /**
   * Package snapshot from the moment of claiming. `null` means "we don't know
   * what was added during the session" — then we uninstall nothing, but the
   * rest of the cleanup still makes sense: the phone must go silent and close
   * apps whether or not the package list could be snapshotted.
   */
  baseline: string[] | null,
  allowlist: string[] = [],
  /**
   * Packages we do NOT uninstall even though they were added during the
   * session. Separate from `allowlist` ("don't force-stop") — this is about
   * "don't remove".
   */
  keepInstalled: string[] = []
): Promise<CleanupReport> {
  const startedAt = Date.now();
  const report: CleanupReport = {
    uninstalled: [],
    failed: [],
    clipboardCleared: false,
    returnedHome: false,
    mediaPaused: false,
    stopped: [],
    durationMs: 0,
  };

  /**
   * Steps that don't depend on each other run at once.
   *
   * Each `adb shell` is a separate USB round-trip costing 50–90 ms regardless
   * of the command. Run one after another they took 1.9 s to release a phone
   * with eleven open apps — time the human spends waiting to leave the device
   * screen. In parallel they cost about the same as one: measured on this farm,
   * seven phones queried at once answer in 124 ms, so neither the USB hub nor
   * `adb` is the bottleneck here.
   *
   * Silence still precedes closing apps: the close step waits for this whole
   * batch, so the phone goes quiet before anything is killed.
   */
  const packageList = (async (): Promise<string[]> => {
    try {
      // Without a snapshot we skip the comparison: removing "everything not on
      // the list" would wipe apps installed permanently by an admin.
      return baseline === null ? [] : await listThirdPartyPackages(tracker, serial);
    } catch (err) {
      // Without the package list there's nothing to compare — the rest of the steps still make sense.
      report.failed.push({ pkg: '(package list)', error: description(err) });
      return [];
    }
  })();

  const recentList = (async (): Promise<string[]> => {
    try {
      return packagesFromRecents(
        await executeShell(tracker, serial, 'dumpsys activity recents')
      );
    } catch (err) {
      report.failed.push({ pkg: '(recent list)', error: description(err) });
      return [];
    }
  })();

  // The clipboard can carry login data from the previous session.
  const clipboard = (async (): Promise<void> => {
    try {
      await executeShell(tracker, serial, 'cmd clipboard clear');
      report.clipboardCleared = true;
    } catch {
      // `cmd clipboard` exists only from Android 12 — skip it on older ones.
    }
  })();

  /**
   * Silence before closing.
   *
   * `KEYCODE_HOME` alone doesn't stop playback: measured on the farm — the
   * phone showed the launcher while a video kept playing with an active audio
   * player. Pause takes effect immediately and destroys nothing, and the close
   * step waits for it; if it fails, the phone is already quiet anyway.
   */
  const silence = (async (): Promise<void> => {
    try {
      await executeShell(tracker, serial, 'cmd media_session dispatch pause');
      report.mediaPaused = true;
    } catch {
      // Older Androids without `media_session` — only the app close remains.
    }
  })();

  const [current, fromRecent, launcher, ime] = await Promise.all([
    packageList,
    recentList,
    homePackage(tracker, serial),
    keyboardPackage(tracker, serial),
    clipboard,
    silence,
  ]);

  /**
   * Uninstalling and closing also run in batches, but the report keeps the
   * input order. A human reads the report and compares across sessions — it
   * must not depend on which command returned first.
   */
  const uninstallResults = await Promise.all(
    toUninstall(current, baseline, keepInstalled)
      .map(async (pkg) => {
        try {
          await uninstallPackage(tracker, serial, pkg);
          return { pkg, error: null as string | null };
        } catch (err) {
          return { pkg, error: description(err) };
        }
      })
  );
  for (const { pkg, error } of uninstallResults) {
    if (error === null) report.uninstalled.push(pkg);
    else report.failed.push({ pkg, error: error });
  }

  /**
   * Closing the apps the tester opened.
   *
   * `force-stop` ends processes together with their foreground services, so
   * playback won't come back via a notification. It does NOT log out of
   * accounts or wipe data — phones prepared with logged-in accounts survive it
   * unharmed, and that's exactly where the boundary of automatic cleanup ends.
   */
  const stopResults = await Promise.all(
    toStop(fromRecent, allowlist, [launcher, ime]).map(async (pkg) => {
      try {
        await executeShell(tracker, serial, `am force-stop ${pkg}`);
        return { pkg, error: null as string | null };
      } catch (err) {
        return { pkg, error: description(err) };
      }
    })
  );
  for (const { pkg, error } of stopResults) {
    if (error === null) report.stopped.push(pkg);
    else report.failed.push({ pkg, error: error });
  }

  // Back to the launcher so the next user doesn't see someone else's screen
  // in the preview.
  try {
    await executeShell(tracker, serial, 'input keyevent KEYCODE_HOME');
    report.returnedHome = true;
  } catch {
    // Returning to the launcher is cosmetic — not worth reporting an error for.
  }

  report.durationMs = Date.now() - startedAt;
  return report;
}
