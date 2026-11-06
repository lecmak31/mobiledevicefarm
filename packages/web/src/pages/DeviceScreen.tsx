import { useState, useEffect } from 'react';
import { useParams } from 'react-router';
import { deviceApi } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import ScreenViewer from '../components/device/ScreenViewer.js';

/**
 * Just the phone preview, in a standalone window.
 *
 * The window is a window ONTO an existing session, not a second session: it doesn't
 * acquire the device or release it. If it did, closing this window would take the
 * phone from the main window — exactly the bug a user reported with two tabs.
 *
 * Without a held session no stream ticket is issued, so instead of an empty black
 * rectangle we say outright what's missing.
 */
export default function DeviceScreen() {
  const { serial } = useParams<{ serial: string }>();
  const t = useT();
  const [device, setDevice] = useState<{ streamUrl: string; model: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  useEffect(() => {
    if (!serial) return;

    deviceApi
      .get(serial)
      .then((d) => {
        setDevice(d.device);
        // The window title is the only place that shows whose screen this is —
        // with several windows open at once, that matters.
        document.title = `${d.device.model ?? serial} — ${serial}`;
      })
      .catch(() => setError(t('screen.loadFailed')));
  }, [serial]);

  if (error) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center p-6">
        <p className="text-sm text-content-muted text-center">{error}</p>
      </div>
    );
  }

  /**
   * The session ended (release / "back" in the main window, or idle timeout). The
   * standalone window isn't a device list — no point bouncing it to the farm. We
   * show a final state: nothing left to do here, the window can be closed.
   * `window.close()` works when the app opened the window (window.open); when not,
   * the message and manual close remain.
   */
  if (finished) {
    return (
      <div className="min-h-screen bg-canvas flex flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-sm text-content">{t('screen.sessionEnded')}</p>
        <button
          onClick={() => window.close()}
          className="bg-brand-navy text-white px-4 py-2 rounded-lg text-sm font-medium"
        >
          {t('screen.closeWindow')}
        </button>
      </div>
    );
  }

  return (
    <div className="h-screen bg-canvas flex flex-col items-center justify-center overflow-hidden px-2 py-2">
      {device ? (
        <ScreenViewer
          streamUrl={device.streamUrl}
          serial={serial}
          onSessionEnded={() => {
            setFinished(true);
            document.title = t('screen.sessionEndedTitle');
          }}
        />
      ) : (
        <p className="text-sm text-content-muted">{t('common.loading')}</p>
      )}
    </div>
  );
}
