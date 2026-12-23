import type { DeviceTracker } from '../tracker.js';
import { executeShell } from '../android/shell.js';
import type { TreeSource } from './registry.js';

/**
 * UI-tree source: the lazy `uiautomator dump`.
 *
 * Works on every farm phone right away — the same command the accessibility
 * audit runs. The cost is known and documented in `notes/en/session-recording.md`:
 * a dump takes 1–5 s and on an animated screen can return `ERROR: could not get
 * idle state`. So naming is best-effort (one dump at a time per device), and the
 * faster source is a daemon with a persistent `UiAutomation` (phase 2b) that
 * plugs into the same seam without changing the rest.
 *
 * Its own temp file, so it doesn't race over `/data/local/tmp/ui-dump.xml` with
 * the accessibility audit, which may happen to be running.
 */
const FILE = '/data/local/tmp/mdf-actions-dump.xml';

export function uiautomatorSource(tracker: DeviceTracker): TreeSource {
  return async (serial: string): Promise<string | null> => {
    try {
      const xml = await executeShell(
        tracker,
        serial,
        `uiautomator dump ${FILE} >/dev/null 2>&1; cat ${FILE}`
      );
      // Empty or an error instead of XML → no name, not a garbage entry.
      return xml.includes('<hierarchy') ? xml : null;
    } catch {
      return null;
    }
  };
}
