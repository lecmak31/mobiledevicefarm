import { providerBaseFor } from '../messaging/device-subscriber.js';
import { env } from '../config/env.js';
import { getSetting } from './settings.service.js';
import type { CleanupReport } from './cleanup.service.js';
import { deviceUrl } from '../provider-url.js';

const TIMEOUT = 30_000;

export async function iosProviderPost(serial: string, path: string, body: unknown = {}) {
  return fetch(`${deviceUrl(providerBaseFor(serial), serial)}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT),
  });
}

/** A failed or incomplete list must not become an empty baseline to delete against. */
export async function captureIosAppBaseline(serial: string): Promise<string[] | null> {
  if (!env.DEVICE_CLEANUP_ENABLED) return null;
  try {
    const res = await fetch(`${deviceUrl(providerBaseFor(serial), serial)}/apps`, {
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!res.ok) return null;
    const body = await res.json() as { apps?: { bundle: string }[] };
    if (!Array.isArray(body.apps) || body.apps.some(a => typeof a.bundle !== 'string' || !a.bundle)) return null;
    return body.apps.map(a => a.bundle);
  } catch { return null; }
}

/**
 * Baseline of crash report names at acquisition — on release we take what has
 * arrived (crashes from this session). No baseline (null) = we can't diff.
 */
export async function captureIosCrashBaseline(serial: string): Promise<string[] | null> {
  if (!(await getSetting('artifacts.crash.enabled').catch(() => true))) return null;
  try {
    const res = await fetch(`${deviceUrl(providerBaseFor(serial), serial)}/crash/list`, {
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!res.ok) return null;
    const body = await res.json() as { reports?: string[] };
    return Array.isArray(body.reports) ? body.reports.map(String) : [];
  } catch { return null; }
}

export async function runIosCleanup(serial: string, baseline: string[] | null): Promise<CleanupReport | null> {
  if (!env.DEVICE_CLEANUP_ENABLED || !baseline) return null;
  // A failure to read the exceptions must stop the removal: an empty list would
  // delete an app the administrator deliberately marked to keep.
  const keepInstalled = await getSetting('cleanup.keepInstalled').catch(() => null);
  if (!Array.isArray(keepInstalled)) return null;
  const current = await captureIosAppBaseline(serial);
  if (!current) return null;
  const keep = new Set([...baseline, ...keepInstalled]);
  const started = Date.now();
  const report: CleanupReport = {
    uninstalled: [], failed: [], stopped: [], clipboardCleared: false,
    returnedHome: false, mediaPaused: false, durationMs: 0,
  };
  for (const bundle of current) {
    // The runner may appear only after the baseline (automatic WDA install).
    if (keep.has(bundle) || bundle.endsWith('.xctrunner')) continue;
    try {
      const res = await iosProviderPost(serial, '/uninstall', { bundle });
      if (res.ok) report.uninstalled.push(bundle);
      else report.failed.push({ pkg: bundle, error: `HTTP ${res.status}` });
    } catch { report.failed.push({ pkg: bundle, error: 'Provider niedostępny' }); }
  }

  // The iOS clipboard can carry an OTP/password from the previous session — clear
  // best-effort (WDA setPasteboard works when WDA is in front; we report the truth).
  report.clipboardCleared = await iosProviderPost(serial, '/clipboard/clear')
    .then((r) => r.ok).catch(() => false);
  // Return to the home screen — so the next person doesn't start in someone else's app.
  // (Home does NOT pause media — same as on Android; iOS has no reliable mechanism
  // for mediaPaused, so it stays false.)
  report.returnedHome = await iosProviderPost(serial, '/button', { button: 'home' })
    .then((r) => r.ok).catch(() => false);

  report.durationMs = Date.now() - started;
  return report;
}
