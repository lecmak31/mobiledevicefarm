import { normalizeOpenUrl } from '@mdf/shared';
import { notifyError } from '../lib/notices.js';
import { useState, useEffect, useRef, useCallback, useMemo, type RefObject } from 'react';
import { useT } from '../lib/i18n/index.js';
import type { TranslationKey } from '../lib/i18n/index.js';
import { useSettingsOptional } from '../lib/settings-context.js';
import RowAction from '../components/ui/RowAction.js';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';
import { useParams, useNavigate } from 'react-router';
import { deviceApi, feedbackApi, getToken, type InspectResult, type InspectBoundsSource, type InspectTree, type InspectTreeNode, type InspectConsoleEntry, type InspectStorage } from '../lib/api.js';
import { saveFailedRelease } from '../lib/release-failure.js';
import { devtoolsUrls } from '../lib/devtools-url.js';
import { markSessionExpired } from '../lib/session-expired.js';
import {
  SimulationWindow,
  reportColorChange,
} from '../components/device/ScreenPresentation.js';
import { useAuth } from '../lib/auth-context.js';
import { useNavGuard } from '../lib/nav-guard.js';
import { roleHasPermission } from '@mdf/shared';
import ScreenViewer from '../components/device/ScreenViewer.js';
import AccessibilityAudit from '../components/device/AccessibilityAudit.js';

type Tab = 'tools' | 'info' | 'files' | 'apps' | 'a11y' | 'audit' | 'shell' | 'logcat' | 'debug' | 'inspect' | 'sms';

/**
 * Device panel tabs.
 *
 * Labels used to come from a map inlined in JSX with English strings; this was
 * the last place in the app outside the translations.
 */
const TABS: { id: Tab; labelKey: TranslationKey }[] = [
  { id: 'tools', labelKey: 'control.tabTools' },
  { id: 'info', labelKey: 'control.tabInfo' },
  { id: 'files', labelKey: 'control.tabFiles' },
  { id: 'apps', labelKey: 'control.tabApps' },
  { id: 'a11y', labelKey: 'control.tabA11y' },
  { id: 'audit', labelKey: 'control.tabAudit' },
  { id: 'shell', labelKey: 'control.tabShell' },
  { id: 'logcat', labelKey: 'control.tabLogcat' },
  { id: 'debug', labelKey: 'control.tabDebug' },
  { id: 'inspect', labelKey: 'control.tabInspect' },
  { id: 'sms', labelKey: 'control.tabSms' },
];

/**
 * Physical keys mapped to Android keycodes when the phone preview has focus.
 * `Tab` is handled separately in `handlePreviewKeyDown` (it goes to the phone,
 * while Shift+Tab stays an escape hatch out of the frame) — so it's not here.
 */
const KEYMAP: Record<string, number> = {
  Backspace: 67, Enter: 66, Escape: 111, Delete: 112,
  ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22,
  Home: 3, ' ': 62,
};

export default function DeviceControl() {
  const { serial } = useParams<{ serial: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  // Same rule the server uses — otherwise the screen would promise actions
  // that end in a denial.
  const canControl = roleHasPermission(
    (user?.role ?? 'viewer') as never,
    'device:control'
  );
  const t = useT();
  const settingsCtx = useSettingsOptional();
  // Show the SMS tab only when the feature is on (the server enforces it anyway);
  // no provider (e.g. in tests) → hidden by default.
  const visibleTabs = TABS.filter((z) => z.id !== 'sms' || Boolean(settingsCtx?.settings['sms.reader.enabled']));
  const [device, setDevice] = useState<any>(null);
  const [session, setSession] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  // A viewer only gets the "Device" tab — starting on 'tools' rendered the control
  // panel under it, every button of which ends in a 403.
  const [tab, setTab] = useState<Tab>(canControl ? 'tools' : 'info');
  useEffect(() => {
    if (!canControl) setTab('info');
  }, [canControl]);
  const [error, setError] = useState('');
  // Device vanished mid-session. `streamDown` comes from the preview (its
  // WebSocket dropped — shown at once). `offlineReason` is the server-confirmed
  // cause from the poll: 'removed' (unplugged — won't return) or 'offline' (hung
  // / rebooting — may return). We only run the auto-return countdown once the
  // server confirms offline, so a browser-side network blip can't end a session.
  const [streamDown, setStreamDown] = useState(false);
  const [offlineReason, setOfflineReason] = useState<'removed' | 'offline' | null>(null);
  const [discRemaining, setDiscRemaining] = useState<number | null>(null);
  // Audio belongs to the preview but is toggled from the tools panel, so its
  // state has to live above both.
  const [audioEnabled, setAudioEnabled] = useState(false);
  /**
   * Whether audio was enabled by the TalkBack prompt. Kept here (not in the
   * accessibility tab) so it survives tab switches; cleared when audio stops,
   * since audio turned off or on elsewhere isn't considered "ours".
   */
  const [soundFromTalkback, setSoundFromTalkback] = useState(false);
  useEffect(() => {
    if (!audioEnabled) setSoundFromTalkback(false);
  }, [audioEnabled]);
  /**
   * Phone is rebooting → overlay on the preview. During a reboot the scrcpy
   * stream freezes and the preview stuck on the last frame as if nothing
   * happened. The overlay clears when the stream returns (`onConnected` after
   * the phone comes back), or on a time-based fallback if it doesn't.
   */
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    if (!restarting) return;
    const id = setTimeout(() => setRestarting(false), 120_000);
    return () => clearTimeout(id);
  }, [restarting]);
  /** Preview frame has focus → physical keyboard goes to the phone. */
  const [previewHasFocus, setPreviewHasFocus] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);
  /** Release confirmation dialog (custom, not the native `confirm`). */
  const [showConfirm, setShowConfirm] = useState(false);
  /** Optional feedback left on release (1–5 rating + comment). */
  const [sessionRating, setSessionRating] = useState<number | null>(null);
  /** Star under the cursor — previews the rating on hover before you click. */
  const [highlightedRating, setHighlightedRating] = useState<number | null>(null);
  const [sessionComment, setSessionComment] = useState('');
  /** Current phone orientation from the preview (reported by ScreenViewer). */
  const [orientation, setOrientation] = useState<'pion' | 'poziom' | null>(null);
  /**
   * WebView inspector (Chrome DevTools Protocol). Active only on the 'inspect'
   * tab. The pick happens on the LEFT preview but the panel lives in the RIGHT
   * tab, so the state is lifted here, next to `audioEnabled`.
   */
  const [inspectStatus, setInspectStatus] = useState<{ target: { title: string; url: string }; boundsSource: InspectBoundsSource; package: string } | null>(null);
  const [inspectEnabled, setInspectEnabled] = useState(false);
  const [inspectResult, setInspectResult] = useState<InspectResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectBusy, setInspectBusy] = useState(false);
  /** Bumped on every successful (re)enable → makes the DOM tree refetch. */
  const [inspectReload, setInspectReload] = useState(0);
  /** Picker vs control: ON = a click picks the element; OFF = taps drive the phone. */
  const [inspectPick, setInspectPick] = useState(true);

  // (Re)open a CDP session against the current foreground WebView. Idempotent on
  // the provider (it reconnects), so it doubles as recovery when the session died
  // because the WebView navigated or was recreated under us.
  const doEnableInspect = useCallback(async () => {
    if (!serial) return;
    setInspectBusy(true);
    try {
      const r = await deviceApi.webviewInspectEnable(serial);
      setInspectEnabled(true);
      setInspectStatus({ target: r.target, boundsSource: r.boundsSource, package: r.package });
      setInspectError(null);
      setInspectReload((k) => k + 1);
    } catch (err: any) {
      setInspectEnabled(false);
      const code = err?.body?.code;
      setInspectError(
        code === 'devtools_open' ? 'devtools_open'
          : code === 'no_webview' || err?.status === 409 ? 'no_webview'
          : err?.message ?? 'error'
      );
      throw err;
    } finally {
      setInspectBusy(false);
    }
  }, [serial]);

  // Auto-detect a WebView that appears AFTER the tab was opened: while the state
  // is "no WebView" or the area couldn't be read (you're on a native screen, or
  // the WebView is still backgrounded), retry enabling every few seconds. Stops
  // itself the moment a real WebView is picked up.
  useEffect(() => {
    if (tab !== 'inspect' || !serial || !canControl) return;
    // 'devtools_open' too: the inspector comes back by itself once the full
    // DevTools window is closed and the WebView's single slot frees up.
    const needsRetry =
      inspectError === 'no_webview' || inspectError === 'devtools_open' || inspectStatus?.boundsSource === 'fullscreen';
    if (!needsRetry) return;
    const h = setInterval(() => {
      doEnableInspect().catch(() => {});
    }, 3000);
    return () => clearInterval(h);
  }, [tab, serial, canControl, inspectError, inspectStatus?.boundsSource, doEnableInspect]);

  // Open a CDP session when the Inspect tab is entered; tear it down on leave or
  // unmount (also covered server-side at session end).
  useEffect(() => {
    if (tab !== 'inspect' || !serial || !canControl) return;
    setInspectResult(null);
    setInspectError(null);
    setInspectStatus(null);
    setInspectEnabled(false);
    doEnableInspect().catch(() => {});
    return () => {
      deviceApi.webviewInspectDisable(serial).catch(() => {});
      setInspectEnabled(false);
      setInspectResult(null);
    };
  }, [tab, serial, canControl, doEnableInspect]);

  const handleInspectPoint = useCallback(
    async (x: number, y: number) => {
      if (!serial || !inspectEnabled) return;
      setInspectBusy(true);
      setInspectError(null);
      try {
        const r = await deviceApi.webviewInspectAt(serial, x, y);
        if (r.found) setInspectResult(r);
        else {
          setInspectResult(null);
          setInspectError('no_element');
        }
      } catch (err: any) {
        setInspectError(err?.message ?? 'pick_failed');
      } finally {
        setInspectBusy(false);
      }
    },
    [serial, inspectEnabled]
  );

  // Select a node from the DOM tree (by child-index path): fetch its details and
  // highlight it on the preview — the counterpart of picking on the screen.
  const selectNodeByPath = useCallback(
    async (path: number[]) => {
      if (!serial || !inspectEnabled) return;
      setInspectBusy(true);
      setInspectError(null);
      try {
        const r = await deviceApi.webviewInspectNode(serial, path);
        if (r.found) setInspectResult(r);
      } catch (err: any) {
        setInspectError(err?.message ?? 'pick_failed');
      } finally {
        setInspectBusy(false);
      }
    },
    [serial, inspectEnabled]
  );
  /** When the session expires from inactivity (epoch ms) and how long is left. */
  const [expiryDeadline, setExpiryDeadline] = useState<number | null>(null);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const timeoutMinRef = useRef(30);
  /**
   * Session taken over elsewhere.
   *
   * A device holds one session, so opening the same phone in another window
   * (or on another machine under the same account) closes the first one. The
   * window that lost its session still showed the image and looked fine, so we
   * surface the takeover explicitly instead of letting the next action fail
   * with an unhelpful "no access to stream".
   */
  const [sessionTakenOver, setSessionTakenOver] = useState(false);
  const [nextBooking, setNextBooking] = useState<{
    startsAt: string;
    by: string;
  } | null>(null);
  const mountedRef = useRef(true);
  /**
   * Deferred device release.
   *
   * Leaving the screen gives the phone back, but with a delay: React StrictMode
   * unmounts and immediately remounts the component, and an instant release
   * would then take the device from ourselves. We keep the handle so a re-entry
   * can cancel this timer rather than relying only on the flag check inside.
   */
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Read by listeners and timers that only see the state from when they registered. */
  const sessionTakenOverRef = useRef(false);
  /**
   * Release already triggered from the button.
   *
   * The button releases the phone and only then navigates, so the unmount timer
   * has nothing left to give back. Without this flag the same device got two
   * `DELETE`s — and the second, run as an admin, could close SOMEONE ELSE'S
   * session if they grabbed the phone in that one second.
   */
  const releasedRef = useRef(false);
  const mySessionRef = useRef<string | null>(null);

  /**
   * Navigation guard.
   *
   * Leaving via the tab bar (rather than Back/Release) gives the phone back
   * silently — no prompt, no chance for feedback. So we register a function the
   * bar asks before navigating: if we hold a session, we intercept and show the
   * same modal as Release. We remember the target here so that after confirming
   * we go where the operator wanted, not always back to the list.
   */
  const { register: registerGuard } = useNavGuard();
  const navigateToRef = useRef<string | null>(null);

  const navigationGuard = useCallback((to: string): boolean => {
    // No session held, already releasing, or taken over elsewhere — let it through.
    if (!mySessionRef.current || releasedRef.current || sessionTakenOverRef.current) {
      return false;
    }
    navigateToRef.current = to;
    setShowConfirm(true);
    return true;
  }, []);

  useEffect(() => {
    registerGuard(navigationGuard);
    return () => registerGuard(null);
  }, [registerGuard, navigationGuard]);

  useEffect(() => {
    if (!serial) return;
    mountedRef.current = true;
    releasedRef.current = false;

    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }

    loadAndAcquire();

    /**
     * Release the device when the tab closes.
     *
     * `sendBeacon` can't send an auth header, so that request always came back
     * 401 and the phone stayed busy until the idle timeout. `fetch` with
     * `keepalive` finishes the request after the tab closes and accepts headers.
     * We listen for `pagehide`, not `beforeunload`, because the latter is often
     * skipped when the browser suspends the tab instead of closing it.
     */
    const releaseOnLeave = () => {
      // Release deletes the active session on the device — if ours was already
      // taken over, this would delete someone else's (or our newer one from another window).
      if (sessionTakenOverRef.current) return;
      const token = getToken();
      void fetch(`/api/v1/devices/${serial}/control`, {
        method: 'DELETE',
        keepalive: true,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }).catch(() => {
        // The tab is going away anyway — no one to show the error to.
      });
    };
    window.addEventListener('pagehide', releaseOnLeave);

    /**
     * Warn on tab close/refresh.
     *
     * `pagehide` above releases the phone anyway, but without asking — and
     * closing the tab is sometimes accidental. The native "leave page?" prompt
     * (the browser ignores our text) gives a chance to go back. We show it only
     * when we really hold a session; in-app navigation doesn't trigger it, so
     * our own post-release transitions stay silent.
     */
    const warnBeforeExit = (e: BeforeUnloadEvent) => {
      if (!mySessionRef.current || releasedRef.current || sessionTakenOverRef.current) {
        return;
      }
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeExit);

    return () => {
      window.removeEventListener('pagehide', releaseOnLeave);
      window.removeEventListener('beforeunload', warnBeforeExit);
      // Delay release to avoid StrictMode double-mount issues
      mountedRef.current = false;
      releaseTimerRef.current = setTimeout(() => {
        releaseTimerRef.current = null;
        if (!mountedRef.current && !sessionTakenOverRef.current && !releasedRef.current) {
          deviceApi.release(serial!).catch(() => {});
        }
      }, 200);
    };
  }, [serial]);

  /**
   * Watch over our own session.
   *
   * Every 15s we ask who holds the device. We compare the session id, not the
   * user: a takeover in another window of the same account closes this session
   * and opens a new one, so the user alone would still match.
   */
  useEffect(() => {
    if (!serial || !mySessionRef.current || sessionTakenOver) return;

    const check = async () => {
      try {
        const data = await deviceApi.get(serial);
        const now = data.activeSession?.id ?? null;
        if (mySessionRef.current && now !== mySessionRef.current) {
          sessionTakenOverRef.current = true;
          setSessionTakenOver(true);
          // The header otherwise showed "busy" and a release button even though
          // the device was already free — take the state from the same response.
          setDevice(data.device);
          return;
        }
        // After a reboot the phone comes back on a NEW stream port (the worker
        // gets a fresh port). When streamUrl changed, refresh it — otherwise the
        // preview keeps retrying the dead old address and never recovers.
        if (data.device?.streamUrl) {
          setDevice((d: any) =>
            d && d.streamUrl !== data.device.streamUrl
              ? { ...d, streamUrl: data.device.streamUrl }
              : d
          );
        }
        // Disconnect cause for the overlay / auto-return. Only the server saying
        // 'offline' counts as confirmed; connectionState separates an unplugged
        // phone ('removed') from a hung/rebooting one ('offline').
        if (data.device?.status === 'offline') {
          setOfflineReason(data.device.connectionState === 'removed' ? 'removed' : 'offline');
        } else {
          setOfflineReason(null);
        }
        // Idle expiry deadline: lastActivityAt + the farm limit. The server bumps
        // activity on every action, so the next poll will move the deadline on
        // its own whenever the operator does anything.
        const last = data.activeSession?.lastActivityAt;
        if (last) {
          timeoutMinRef.current = data.sessionTimeoutMins ?? timeoutMinRef.current;
          setExpiryDeadline(new Date(last).getTime() + timeoutMinRef.current * 60_000);
        }
      } catch {
        // A momentary loss of connectivity doesn't mean someone took the device over.
      }
    };

    // Poll faster while the preview is down, so the cause (and whether to end)
    // is known within a few seconds, not up to 15.
    const handle = setInterval(check, streamDown ? 3_000 : 15_000);
    return () => clearInterval(handle);
  }, [serial, session, sessionTakenOver, streamDown]);

  // Countdown to expiry — ticks once a second between server polls.
  useEffect(() => {
    if (expiryDeadline == null) { setRemainingSec(null); return; }
    const tick = () => setRemainingSec(Math.round((expiryDeadline - Date.now()) / 1000));
    tick();
    const h = setInterval(tick, 1000);
    return () => clearInterval(h);
  }, [expiryDeadline]);

  // Idle expiry: at zero the server releases the phone (its sweep runs every
  // 15 s), so return to the list instead of sitting on a dead "0:00" dialog. One
  // fresh read first — activity in the last poll gap (e.g. touches) may already
  // have moved the deadline on the server.
  const expiredCheckRef = useRef(false);
  useEffect(() => {
    if (!mySessionRef.current || sessionTakenOver || remainingSec == null || remainingSec > 0) return;
    if (expiredCheckRef.current) return;
    expiredCheckRef.current = true;
    void (async () => {
      try {
        const data = await deviceApi.get(serial!);
        const last = data.activeSession?.lastActivityAt;
        const stillMine = data.activeSession?.id === mySessionRef.current;
        if (stillMine && last) {
          const deadline = new Date(last).getTime() + (data.sessionTimeoutMins ?? timeoutMinRef.current) * 60_000;
          if (deadline > Date.now() + 1000) {
            setExpiryDeadline(deadline);
            return;
          }
        }
      } catch {
        /* no connectivity — leave anyway, the server releases on its own */
      } finally {
        expiredCheckRef.current = false;
      }
      if (releasedRef.current) return;
      releasedRef.current = true;
      markSessionExpired(serial!);
      navigate('/');
    })();
  }, [remainingSec, sessionTakenOver, serial, navigate]);

  // Grace countdown: the preview is down AND the server confirms offline. Removed
  // = won't return → short buffer (15 s); offline = may reboot → longer (60 s).
  // At zero we end the session and return to the list. An operator's reboot takes
  // the phone off adb too, so it waits out the reboot's own 120 s limit first.
  useEffect(() => {
    if (restarting || !streamDown || !offlineReason) { setDiscRemaining(null); return; }
    const total = offlineReason === 'removed' ? 15 : 60; // seconds
    const deadline = Date.now() + total * 1000;
    const tick = () => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      setDiscRemaining(left);
      if (left <= 0) endOnDisconnect();
    };
    tick();
    const h = setInterval(tick, 1000);
    return () => clearInterval(h);
  }, [restarting, streamDown, offlineReason]);

  /** "Stay" — bumps activity on the server and pushes back the deadline immediately. */
  async function extendSession() {
    try {
      await deviceApi.keepalive(serial!);
      setExpiryDeadline(Date.now() + timeoutMinRef.current * 60_000);
    } catch {
      // No connectivity — the old deadline stays and the countdown keeps running.
    }
  }

  async function retakeover() {
    setError('');
    try {
      const acquired = await deviceApi.acquire(serial!);
      setSession(acquired.session);
      mySessionRef.current = acquired.session?.id ?? null;
      sessionTakenOverRef.current = false;
      setSessionTakenOver(false);
      setDevice((d: any) => ({ ...d, status: 'busy' }));
    } catch (err: any) {
      setError(err?.message ?? t('control.reacquireFailed'));
    }
  }

  async function loadAndAcquire() {
    try {
      const data = await deviceApi.get(serial!);
      setDevice(data.device);

      /**
       * A role without control permission has no reason to acquire the device.
       *
       * It used to try anyway, get a 403 and show a raw "Insufficient
       * permissions" — a message that explains neither what's wrong nor what to
       * do. Now we say it plainly and show what's allowed to be viewed.
       */
      if (!canControl) {
        setLoading(false);
        return;
      }

      // If already my session, just use it
      if (data.activeSession?.userId === user?.id) {
        setSession(data.activeSession);
        mySessionRef.current = data.activeSession.id ?? null;
        setLoading(false);
        return;
      }

      // If device is available or busy (might be stale), try to acquire
      if (!data.activeSession || data.device.status === 'online') {
        try {
          const acquired = await deviceApi.acquire(serial!);
          setSession(acquired.session);
          mySessionRef.current = acquired.session?.id ?? null;
          setDevice((d: any) => ({ ...d, status: 'busy' }));
          // Acquire succeeded, but the schedule will reclaim the device when
          // someone else's booking starts — better to know before a long test,
          // not during it.
          setNextBooking(acquired.nextBooking ?? null);
        } catch (err: any) {
          // Only show error if it's genuinely another user
          try {
            // `body` carries the parsed server response; `message` is already a
            // human-ready string, but here we need `code`.
            const parsed = err.body ?? JSON.parse(err.message);
            if (parsed.code === 'booked') {
              // The API returns who holds the booking and until when — without it
              // the user only knows it's not possible, not when to try again.
              const until = parsed.booking?.endsAt
                ? new Date(parsed.booking.endsAt).toLocaleString(undefined, {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : null;
              setError(
                [
                  t('control.booked'),
                  parsed.booking?.by ? t('control.bookedBy', { name: parsed.booking.by }) : null,
                  until ? t('control.bookedUntil', { time: until }) : null,
                ]
                  .filter(Boolean)
                  .join(' — ')
              );
            } else if (parsed.error?.includes('already in use')) {
              setError(t('control.inUse'));
            } else if (parsed.error?.includes('offline')) {
              setError(t('control.offline'));
            } else {
              setError(parsed.error || t('control.unavailable'));
            }
          } catch {
            setError(t('control.unavailable'));
          }
        }
      } else if (data.activeSession) {
        setError(t('control.inUse'));
      }
    } catch (err: any) {
      // Only a 404 is "not found"; a network error or a 500 used to look the same and
      // hid the real cause. The ApiError message is already translated from its code.
      setError(err?.status === 404 ? t('control.notFound') : err?.message || t('control.unavailable'));
    } finally {
      setLoading(false);
    }
  }

  /**
   * Leaving the screen doesn't wait for the phone to be cleaned up.
   *
   * Release uninstalls session-loaded apps, clears the clipboard, closes apps
   * and returns to the home screen — a dozen adb round-trips, measured at 1.9s
   * on a phone with eleven apps open. Waiting to navigate meant staring two more
   * seconds at a phone you no longer use. Release still runs to completion — no
   * one just has to watch it; if it fails, the device list reports it (the phone
   * stays busy there, with a message above the list, since this screen is gone).
   */
  /**
   * The arrow and the red Release button don't release immediately — they open
   * the app's dialog. The native `window.confirm` popped up as an ugly browser
   * alert and broke context; our own dialog keeps the theme and is accessible
   * (role `dialog`, Escape, focus on the button).
   */
  function handleRelease() {
    setShowConfirm(true);
  }

  /**
   * The actual release after confirmation. Irreversible: gives the phone back
   * and cleans up (uninstalls session apps, clears the clipboard, returns home).
   */
  function doRelease() {
    setShowConfirm(false);
    releasedRef.current = true;
    // Best-effort feedback — doesn't block giving the phone back or navigation.
    if (sessionRating != null || sessionComment.trim()) {
      void feedbackApi
        .submit(serial!, { rating: sessionRating, comment: sessionComment.trim() || undefined })
        .catch(() => {});
    }
    void deviceApi.release(serial!).catch(() => {
      saveFailedRelease(serial!);
    });
    // The nav guard remembered where the operator wanted to go; if the dialog
    // was opened by Back/Release there's no target, so we go back to the list.
    const target = navigateToRef.current ?? '/';
    navigateToRef.current = null;
    navigate(target);
  }

  /**
   * The session ended server-side (idle timeout or release in another window) —
   * the provider closed the stream with code 4001. We go back to the list with
   * a message instead of leaving a dead preview and a release button.
   *
   * Our own release skips this: `handleRelease` already navigates and sets
   * `releasedRef`, so we bail — otherwise clicking Release would also show a
   * "session expired" message.
   */
  function handleSessionExpired() {
    if (releasedRef.current) return;
    releasedRef.current = true;
    markSessionExpired(serial!);
    navigate('/');
  }

  /**
   * The device is gone (unplugged, or offline past its grace window): free the
   * session and return to the list. Unlike a plain back-navigation we release
   * here, because the phone won't do its own cleanup — and a held, offline phone
   * would just sit "busy" for others until the idle timeout.
   */
  function endOnDisconnect() {
    if (releasedRef.current) return;
    releasedRef.current = true;
    markSessionExpired(serial!);
    void deviceApi.release(serial!).catch(() => {});
    navigate('/');
  }

  /**
   * The physical keyboard drives the phone ONLY when the preview frame has focus.
   *
   * The listener used to sit on `window` and `preventDefault` every key outside
   * text fields — so Cmd+R didn't refresh, Ctrl+C typed "c" to the phone, and Tab
   * didn't move through the operator UI. Now we handle a key only when the frame
   * ITSELF has focus (`e.target === e.currentTarget`, not the inner audio button),
   * and pass modifier shortcuts through to the browser.
   */
  function handlePreviewKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // With the frame focused, Tab should move through the PHONE's fields, not
    // escape to the browser (KEYCODE_TAB = 61). Shift+Tab stays the escape hatch:
    // we let it through, so the keyboard can still leave the frame when wanted.
    if (e.key === 'Tab') {
      if (e.shiftKey) return;
      e.preventDefault();
      deviceApi.keyevent(serial!, 61).catch(() => {});
      return;
    }
    const keycode = KEYMAP[e.key];
    if (keycode !== undefined) {
      e.preventDefault();
      deviceApi.keyevent(serial!, keycode).catch(() => {});
    } else if (e.key.length === 1) {
      e.preventDefault();
      deviceApi.inputText(serial!, e.key).catch(() => {});
    }
  }

  if (loading) return <p className="text-content-muted p-8">{t('common.loading')}</p>;
  if (!device) return <p className="text-danger-content p-8">{error || t('control.notFound')}</p>;

  /**
   * The preview on its own in a separate window.
   *
   * The window name includes the serial, so a second click returns to the
   * already-open window instead of multiplying copies. We size it from the
   * phone's aspect ratio — a 16:9 window for a portrait screen would leave
   * black bars on the sides.
   */
  function handlePopOut() {
    const width = 420;
    const ratio =
      device?.displayWidth && device?.displayHeight
        ? device.displayHeight / device.displayWidth
        : 16 / 9;
    const height = Math.min(
      Math.round(width * ratio) + 40,
      Math.round(window.screen.availHeight * 0.9)
    );
    window.open(
      `/devices/${serial}/screen`,
      `mdf-screen-${serial}`,
      `popup=yes,width=${width},height=${height}`
    );
  }

  const isMySession = session?.userId === user?.id;
  const statusLabel =
    device.status === 'online'
      ? t('devices.statusOnline')
      : device.status === 'busy'
        ? t('devices.statusBusy')
        : t('devices.statusOffline');

  return (
    <div className="h-[calc(100vh-3.5rem-3rem)] flex flex-col">
      {/* Explanation shown after enabling color simulation — see `ScreenPresentation`. */}
      <SimulationWindow user={user?.id} />

      {/* Idle-expiry warning — with countdown and a "Stay" button. */}
      {isMySession && !sessionTakenOver && remainingSec != null && remainingSec <= 120 && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="idle-tytul"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="bg-surface rounded-xl shadow-xl border border-border-subtle w-full max-w-sm p-5 text-center">
            <h2 id="idle-tytul" className="text-base font-semibold text-content">{t('control.idleTitle')}</h2>
            <p className="text-sm text-content-muted mt-2 leading-snug">{t('control.idleBody')}</p>
            <p className="text-3xl font-bold text-content mt-3 tabular-nums">{formatSec(Math.max(0, remainingSec))}</p>
            <p className="text-[11px] text-content-faint">{t('control.idleCountdown')}</p>
            <button
              autoFocus
              onClick={extendSession}
              className="mt-4 w-full bg-brand-navy text-white px-3 py-2 rounded-lg text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
            >
              {t('control.idleStay')}
            </button>
          </div>
        </div>
      )}

      {/* Release confirmation — the app's dialog instead of the native confirm. */}
      <ConfirmDialog
        open={showConfirm}
        title={t('control.release')}
        confirmLabel={t('control.release')}
        cancelLabel={t('common.cancel')}
        maxWidthClass="max-w-md"
        destructive
        onConfirm={doRelease}
        onCancel={() => {
          // Transition cancelled — we stay, so clear the remembered target.
          navigateToRef.current = null;
          setShowConfirm(false);
        }}
      >
        <p>{t('control.confirmRelease')}</p>
        {/* Optional session feedback — nothing requires it, it just helps improve
            the farm. Empty = release without saving. */}
        <div className="mt-4 border-t border-border-subtle pt-4">
          <p className="text-center text-sm font-medium text-content">{t('feedback.rateSession')}</p>
          <div
            className="mt-2 flex items-center justify-center gap-1"
            role="group"
            aria-label={t('feedback.rateSession')}
            onMouseLeave={() => setHighlightedRating(null)}
          >
            {[1, 2, 3, 4, 5].map((n) => {
              // On hover we preview the rating; without hover, the selected one.
              const filled = n <= (highlightedRating ?? sessionRating ?? 0);
              return (
                <button
                  key={n}
                  type="button"
                  aria-label={t('feedback.stars', { n })}
                  aria-pressed={sessionRating === n}
                  onMouseEnter={() => setHighlightedRating(n)}
                  onFocus={() => setHighlightedRating(n)}
                  onBlur={() => setHighlightedRating(null)}
                  onClick={() => setSessionRating((o) => (o === n ? null : n))}
                  className={`px-1 text-3xl leading-none transition-colors ${
                    filled ? 'text-amber-400' : 'text-content-faint hover:text-amber-300'
                  }`}
                >
                  {filled ? '★' : '☆'}
                </button>
              );
            })}
          </div>
          <textarea
            rows={4}
            value={sessionComment}
            onChange={(e) => setSessionComment(e.target.value)}
            maxLength={2000}
            placeholder={t('feedback.commentPlaceholder')}
            className="mt-3 w-full resize-y rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm text-content placeholder:text-content-faint focus:border-transparent focus:outline-none focus:ring-2 focus:ring-brand-red"
          />
        </div>
      </ConfirmDialog>
      {/* Split layout: phone left, tools right */}
      <div className="flex gap-4 flex-1 min-h-0">

        {/* LEFT: Phone screen — always visible */}
        <div className="flex-shrink-0 flex flex-col items-center min-h-0">
          {!canControl ? (
            <div className="w-64 flex-1 min-h-0 flex items-center justify-center">
              <div className="bg-surface-raised rounded-lg p-4 text-center">
                <p className="text-sm text-content-muted">{t('control.noPreviewForRole')}</p>
              </div>
            </div>
          ) : sessionTakenOver ? (
            <div className="w-64 flex-1 min-h-0 flex items-center justify-center">
              <div className="bg-warn-surface border border-warn-border rounded-lg p-4 text-center">
                <p className="text-sm font-medium text-warn-content">{t('control.takenOver')}</p>
                <p className="text-xs text-warn-content mt-1 leading-snug">{t('control.takenOverHint')}</p>
                <button
                  onClick={retakeover}
                  className="mt-3 bg-brand-navy text-white px-3 py-1.5 rounded-lg text-sm font-medium"
                >
                  {t('control.reacquire')}
                </button>
              </div>
            </div>
          ) : device.streamUrl ? (
            <>
              {/* Whether the physical keyboard reaches the phone. Without this the
                  operator typed "blind", not knowing if or where keys went; now we
                  show the state visually and announce it to the screen reader. */}
              <div
                aria-live="polite"
                className={`h-5 mb-1 flex items-center gap-1 text-[11px] ${
                  previewHasFocus ? 'text-accent-content font-medium' : 'text-content-faint'
                }`}
              >
                <span aria-hidden="true">⌨</span>
                {previewHasFocus ? t('control.keyboardActive') : t('control.keyboardHint')}
              </div>
              {/* The frame is focusable, and we capture keys only when it itself
                  has focus — see `handlePreviewKeyDown`. `onPointerDown` sets focus
                  manually, because the canvas calls `preventDefault` and blocks the
                  default focus shift on click. */}
              <div
                ref={previewRef}
                tabIndex={0}
                onKeyDown={handlePreviewKeyDown}
                onPointerDown={() => previewRef.current?.focus()}
                onFocus={(e) => { if (e.target === e.currentTarget) setPreviewHasFocus(true); }}
                onBlur={(e) => { if (e.target === e.currentTarget) setPreviewHasFocus(false); }}
                /* `flex-1 min-h-0` MUST stay: ScreenViewer scales to the parent's
                   height (ResizeObserver), and without it collapsed to zero. The
                   focus state is shown by the badge above, so we don't paint a
                   big ring around an empty column. */
                className="relative flex-1 min-h-0 w-full flex flex-col items-center outline-none"
              >
                {restarting && (
                  <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl bg-black/70 text-white">
                    <div className="text-sm font-medium animate-pulse">{t('control.rebooting')}</div>
                    <div className="max-w-[80%] text-center text-xs text-white/70">{t('control.rebootingHint')}</div>
                    <button onClick={() => setRestarting(false)} className="mt-1 text-xs underline text-white/80">
                      {t('common.close')}
                    </button>
                  </div>
                )}
                {/* Device vanished mid-session. Shown at once (streamDown); the
                    countdown + unplugged/hung wording follow once the server
                    confirms offline. "Back now" lets the operator leave early. */}
                {streamDown && !restarting && (
                  <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 rounded-2xl bg-black/75 px-5 text-center text-white">
                    {offlineReason === 'removed' ? (
                      <>
                        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#ED9183" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M9 3v4M15 3v4M7 7h10v4a5 5 0 0 1-10 0V7Z" /><path d="M12 16v3" /><path d="M4 20 20 4" />
                        </svg>
                        <div className="text-sm font-semibold">{t('control.discRemovedTitle')}</div>
                        <div className="max-w-[180px] text-xs text-white/70">{t('control.discRemovedBody')}</div>
                      </>
                    ) : (
                      <>
                        <span className="h-6 w-6 rounded-full border-2 border-white/25 border-t-white/80 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        <div className="text-sm font-semibold">{t('control.discLostTitle')}</div>
                        <div className="max-w-[180px] text-xs text-white/70">
                          {t(offlineReason === 'offline' ? 'control.discLostBody' : 'control.discReconnecting')}
                        </div>
                      </>
                    )}
                    {discRemaining != null && discRemaining > 0 && (
                      <div className="font-mono text-xs text-white/90">{t('control.discReturnIn', { sec: String(discRemaining) })}</div>
                    )}
                    <button
                      onClick={() => navigate('/')}
                      className="mt-1 text-xs font-medium text-white/90 underline underline-offset-2 hover:text-white"
                    >
                      {t('control.discReturnNow')}
                    </button>
                  </div>
                )}
                <ScreenViewer
                  streamUrl={device.streamUrl}
                  serial={serial}
                  onSessionEnded={handleSessionExpired}
                  onConnected={() => { setRestarting(false); setStreamDown(false); }}
                  onDisconnected={() => setStreamDown(true)}
                  audioEnabled={audioEnabled}
                  onAudioToggle={setAudioEnabled}
                  onOrientation={setOrientation}
                  /* Pick (a click selects the element instead of tapping) only
                     when a WebView is actually detected — in "no WebView" / "full
                     screen" states taps must still drive the phone, so you can
                     navigate to a screen that HAS a WebView (auto-detect then
                     kicks in). Picker off → normal control too. */
                  inspectMode={tab === 'inspect' && inspectPick && inspectEnabled && inspectStatus?.boundsSource !== 'fullscreen'}
                  onInspectPoint={handleInspectPoint}
                  inspectHighlight={tab === 'inspect' ? inspectResult?.highlight ?? null : null}
                  /* The tools panel must fit the tabs and keys — without this
                     limit a large phone screen pushed them out of view. */
                  maxWidthShare={0.28}
                />
              </div>
            </>
          ) : (
            <div className="w-52 h-full bg-term-bg rounded-2xl flex items-center justify-center text-content-muted text-sm">
              {t('control.noStream')}
            </div>
          )}
        </div>

        {/* RIGHT: Tabs + content */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/*
            The header is in the right column, ABOVE the tabs — not above the split.
            That lets the left preview column reach from the very top and get the
            full height: ScreenViewer scales to the parent's height, so every pixel
            of reclaimed vertical space enlarges the phone — the only thing worth
            the room here.
          */}
          <div className="flex items-center justify-between flex-shrink-0">
            <div className="flex items-center gap-3">
              {/* The arrow alone says nothing to a screen reader, and this button
                  does more than it looks: it exits and gives the phone back. */}
              <button
                onClick={handleRelease}
                aria-label={t('control.back')}
                className="flex items-center justify-center w-8 h-8 rounded-lg text-content-faint hover:text-content hover:bg-surface-raised text-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
              >
                &larr;
              </button>
              <h1 className="text-base font-bold text-content">{device.metadata?.customName || device.model || device.serial}</h1>
              <span className="text-xs text-content-muted">
                {device.manufacturer} &middot; Android {device.osVersion} &middot; SDK {device.sdkVersion} &middot; {device.abi}
                {device.displayWidth && device.displayHeight && ` · ${device.displayWidth}x${device.displayHeight}`}
                &middot; {device.serial}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                device.status === 'online' ? 'bg-ok-surface text-ok-content' :
                device.status === 'busy' ? 'bg-warn-surface text-warn-content' :
                'bg-surface-raised text-content-muted'
              }`}>{statusLabel}</span>
            </div>
            {/* Pop-out and Release on one header row — both are device actions,
                and sharing a row costs no vertical space. */}
            <div className="flex items-center gap-2">
              {isMySession && device.streamUrl && !sessionTakenOver && (
                <button
                  onClick={handlePopOut}
                  title={t('control.popOutHint')}
                  className="flex items-center gap-1.5 border border-border-strong text-content px-3 py-1 rounded-lg text-sm font-medium hover:bg-surface-raised"
                >
                  <span aria-hidden="true">&#8599;</span>
                  {t('control.popOut')}
                </button>
              )}
              {/* The divider separates the safe pop-out from the irreversible
                  Release — otherwise they sat right next to each other and it was
                  easy to hit release while reaching for the preview. */}
              {isMySession && device.streamUrl && !sessionTakenOver && (
                <span className="w-px self-stretch bg-border-subtle mx-1" aria-hidden="true" />
              )}
              {isMySession && !sessionTakenOver && (
                <button onClick={handleRelease} className="bg-brand-red hover:bg-brand-red-dark text-white px-3 py-1 rounded-lg text-sm font-medium">{t('control.release')}</button>
              )}
            </div>
          </div>

          {!canControl && (
            <div className="bg-warn-surface border border-warn-border text-warn-content px-3 py-2 rounded-lg mb-2 text-sm flex-shrink-0">
              <p className="font-medium">{t('control.viewOnly')}</p>
              <p className="text-xs mt-0.5">{t('control.viewOnlyHint', { role: user?.role ?? '' })}</p>
            </div>
          )}

          {error && <div className="bg-danger-surface text-danger-content px-3 py-2 rounded-lg mb-2 text-sm flex-shrink-0">{error}</div>}

          {nextBooking && (
            <div className="bg-warn-surface text-warn-content border border-warn-border px-3 py-2 rounded-lg mb-2 text-sm flex-shrink-0">
              {t('control.willBeReleased', {
                time: new Date(nextBooking.startsAt).toLocaleString(undefined, {
                  day: '2-digit',
                  month: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                }),
                name: nextBooking.by,
              })}
            </div>
          )}

          {/* Wrap instead of clip: in a narrow window the last tabs (e.g. remote
              debugging) ran off-screen and couldn't be clicked. */}
          <div className="flex flex-wrap gap-1 pt-2 border-b border-border-subtle flex-shrink-0">
            {(canControl ? visibleTabs : visibleTabs.filter((z) => z.id === 'info')).map(({ id: tabId, labelKey }) => (
              <button
                key={tabId}
                onClick={() => setTab(tabId)}
                className={`px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
                  tab === tabId
                    ? 'border-accent-content text-content'
                    : 'border-transparent text-content-muted hover:text-content'
                }`}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>

          <div className="flex-1 bg-surface rounded-b-xl shadow-sm border border-t-0 border-border-subtle p-4 overflow-auto min-h-0">
            {tab === 'tools' && (
              <ToolsTab serial={serial!} audioEnabled={audioEnabled} onAudioToggle={setAudioEnabled} orientation={orientation} onRebooting={() => setRestarting(true)} />
            )}
            {tab === 'info' && <DeviceInfoTab serial={serial!} isAdmin={user?.role === 'super-admin' || user?.role === 'admin'} />}
            {tab === 'files' && <FilesTab serial={serial!} />}
            {tab === 'apps' && <AppsTab serial={serial!} />}
            {tab === 'a11y' && <AccessibilityTab serial={serial!} audioEnabled={audioEnabled} onAudioToggle={setAudioEnabled} soundFromTalkback={soundFromTalkback} onSoundFromTalkback={setSoundFromTalkback} />}
            {tab === 'audit' && <AccessibilityAudit serial={serial!} />}
            {tab === 'shell' && <ShellTab serial={serial!} canControl={isMySession} />}
            {tab === 'logcat' && <LogcatTab serial={serial!} />}
            {tab === 'debug' && <DebugTab serial={serial!} />}
            {tab === 'inspect' && (
              <InspectTab
                serial={serial!}
                status={inspectStatus}
                enabled={inspectEnabled}
                result={inspectResult}
                error={inspectError}
                busy={inspectBusy}
                pick={inspectPick}
                onPickChange={setInspectPick}
                onSelectPath={selectNodeByPath}
                onReenable={doEnableInspect}
                onDevtoolsOpened={() => {
                  setInspectEnabled(false);
                  setInspectResult(null);
                  setInspectError('devtools_open');
                }}
                reloadKey={inspectReload}
              />
            )}
            {tab === 'sms' && <SmsTab serial={serial!} />}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * WebView inspector panel — the DevTools-style read of the element picked on the
 * preview. The pick itself happens in the parent (click on the left column); here
 * we only render what came back from CDP.
 */
/**
 * Opening the full Chrome DevTools for the page. The window is opened inside the
 * click (before the API round-trip), or the popup blocker eats it. The frontend
 * comes from the phone's stream port (see lib/devtools-url); only when the
 * WebView's revision is unknown does it fall back to a `devtools://` link to
 * paste into Chrome's address bar.
 */
/**
 * Say in the already-opened tab why DevTools isn't there, instead of closing it —
 * a tab that flashes open and shut tells the user nothing. `about:blank` opened
 * by this page is same-origin, so we can write into it.
 */
function explainIn(win: Window | null, message: string) {
  if (!win || win.closed) return;
  try {
    const doc = win.document;
    doc.title = 'DevTools';
    doc.body.style.cssText = 'font: 14px system-ui, sans-serif; padding: 24px; color: #333';
    doc.body.textContent = message;
  } catch {
    win.close();
  }
}

/** Clipboard write that also works on plain http, where `navigator.clipboard` is absent. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function useDevtoolsLauncher(serial: string, onOpened: () => void) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const launch = async (mode: 'open' | 'copy') => {
    const win = mode === 'open' ? window.open('about:blank', '_blank') : null;
    setBusy(true);
    setNote(null);
    setLink(null);
    try {
      const r = await deviceApi.webviewDevtools(serial);
      const urls = devtoolsUrls(r.streamUrl, r.ticket, r.revision);
      onOpened();
      if (mode === 'open' && urls.hosted && win) {
        win.opener = null;
        win.location.href = urls.hosted;
        return;
      }
      // The link prefers the farm-served frontend: it opens in any tab (or can be
      // sent to someone) within the ticket's minute. `devtools://` is only the
      // last resort — Chrome's built-in DevTools won't connect to a non-localhost
      // `ws=`, so it's useless across the network.
      const link = urls.hosted ?? urls.bundled;
      if (mode === 'open') explainIn(win, t('inspect.devtoolsNoHosted'));
      setLink(link);
      const copied = await copyText(link);
      setNote(mode === 'open' ? t('inspect.devtoolsNoHosted') : copied ? t('inspect.devtoolsCopied') : null);
    } catch (err: any) {
      const msg =
        err?.body?.code === 'no_webview' ? t('inspect.noWebviewTitle')
          : err?.status === 403 ? t('inspect.devtoolsNeedsSession')
          : t('inspect.devtoolsFailed');
      explainIn(win, msg);
      setNote(msg);
    } finally {
      setBusy(false);
    }
  };

  return { busy, link, note, launch };
}

function DevtoolsButtons({ launcher }: { launcher: ReturnType<typeof useDevtoolsLauncher> }) {
  const t = useT();
  return (
    <>
      <button
        onClick={() => { void launcher.launch('open'); }}
        disabled={launcher.busy}
        title={t('inspect.devtoolsOpenHint')}
        className="inline-flex items-center gap-1 border border-border-strong rounded-lg px-2 py-1 text-xs text-content hover:bg-surface-raised disabled:opacity-50"
      >
        ↗ {t('inspect.devtoolsOpen')}
      </button>
      <button
        onClick={() => { void launcher.launch('copy'); }}
        disabled={launcher.busy}
        title={t('inspect.devtoolsLinkHint')}
        className="inline-flex items-center gap-1 border border-border-strong rounded-lg px-2 py-1 text-xs text-content-muted hover:bg-surface-raised disabled:opacity-50"
      >
        ⧉ {t('inspect.devtoolsCopy')}
      </button>
    </>
  );
}

function DevtoolsLinkBox({ launcher }: { launcher: ReturnType<typeof useDevtoolsLauncher> }) {
  const t = useT();
  if (!launcher.link && !launcher.note) return null;
  return (
    <div className="flex flex-col gap-1 text-xs">
      {launcher.note && <p className="text-content-muted">{launcher.note}</p>}
      {launcher.link && (
        <>
          <input
            readOnly
            value={launcher.link}
            onFocus={(e) => e.currentTarget.select()}
            aria-label={t('inspect.devtoolsCopy')}
            className="font-mono text-[11px] w-full bg-surface-raised border border-border-subtle rounded px-2 py-1 text-content"
          />
          <p className="text-content-faint">
            {t(launcher.link.startsWith('devtools://') ? 'inspect.devtoolsBundledHint' : 'inspect.devtoolsLinkHint')}
          </p>
        </>
      )}
    </div>
  );
}

function InspectTab({ serial, status, enabled, result, error, busy, pick, onPickChange, onSelectPath, onReenable, onDevtoolsOpened, reloadKey }: {
  serial: string;
  status: { target: { title: string; url: string }; boundsSource: InspectBoundsSource; package: string } | null;
  enabled: boolean;
  result: InspectResult | null;
  error: string | null;
  busy: boolean;
  pick: boolean;
  onPickChange: (v: boolean) => void;
  onSelectPath: (path: number[]) => void;
  onReenable: () => Promise<void>;
  onDevtoolsOpened: () => void;
  reloadKey: number;
}) {
  const t = useT();
  const [view, setView] = useState<'dom' | 'element' | 'console' | 'storage'>('dom');
  const node = result?.found ? result.node : undefined;
  const launcher = useDevtoolsLauncher(serial, onDevtoolsOpened);
  const [closing, setClosing] = useState(false);

  // Full DevTools holds the WebView's only DevTools slot — the inspector waits.
  if (error === 'devtools_open') {
    return (
      <div className="max-w-xl flex flex-col gap-2">
        <div className="bg-surface-raised border border-border-subtle px-3 py-2 rounded-lg text-sm">
          <p className="font-medium text-content">{t('inspect.devtoolsActiveTitle')}</p>
          <p className="text-xs mt-1 leading-snug text-content-muted">{t('inspect.devtoolsActiveHint')}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={async () => {
              setClosing(true);
              try {
                await deviceApi.webviewDevtoolsClose(serial);
                await onReenable().catch(() => {});
              } finally {
                setClosing(false);
              }
            }}
            disabled={closing}
            className="border border-danger-border text-danger-content rounded-lg px-2 py-1 text-xs hover:bg-danger-surface disabled:opacity-50"
          >
            {t('inspect.devtoolsClose')}
          </button>
          <DevtoolsButtons launcher={launcher} />
        </div>
        <DevtoolsLinkBox launcher={launcher} />
      </div>
    );
  }

  // No debuggable WebView on the device — the common, explainable case.
  if (error === 'no_webview') {
    return (
      <div className="max-w-xl flex flex-col gap-2">
        <div className="bg-warn-surface border border-warn-border text-warn-content px-3 py-2 rounded-lg text-sm">
          <p className="font-medium">{t('inspect.noWebviewTitle')}</p>
          <p className="text-xs mt-1 leading-snug">{t('inspect.noWebviewHint')}</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-content-muted">
          <button
            onClick={() => { void onReenable().catch(() => {}); }}
            disabled={busy}
            className="border border-border-strong rounded-lg px-2 py-1 hover:bg-surface-raised disabled:opacity-50"
          >
            ↻ {t('inspect.reconnect')}
          </button>
          <span className="text-content-faint">{t('inspect.autodetecting')}</span>
        </div>
      </div>
    );
  }

  if (busy && !enabled) {
    return <p className="text-content-muted text-sm">{t('inspect.connecting')}</p>;
  }

  const STYLE_KEYS = ['display', 'position', 'color', 'background-color', 'font-size', 'font-weight', 'line-height', 'padding', 'margin', 'border'];

  return (
    <div className="flex flex-col gap-3 text-sm">
      {/* Mode toggle (pick vs control) + connection status. */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="inline-flex rounded-lg border border-border-strong overflow-hidden text-xs font-medium" role="group" aria-label={t('inspect.modeLabel')}>
          <button
            onClick={() => onPickChange(true)}
            aria-pressed={pick}
            title={t('inspect.modePickHint')}
            className={`px-2.5 py-1 ${pick ? 'bg-brand-navy text-white' : 'bg-surface text-content-muted hover:bg-surface-raised'}`}
          >
            {t('inspect.modePick')}
          </button>
          <button
            onClick={() => onPickChange(false)}
            aria-pressed={!pick}
            title={t('inspect.modeControlHint')}
            className={`px-2.5 py-1 ${!pick ? 'bg-brand-navy text-white' : 'bg-surface text-content-muted hover:bg-surface-raised'}`}
          >
            {t('inspect.modeControl')}
          </button>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-ok-surface text-ok-content">
          <span className="w-1.5 h-1.5 rounded-full bg-accent-content" aria-hidden="true" />
          {t('inspect.source')}
        </span>
        {status && status.boundsSource !== 'uiautomator' && (
          <span className="text-[11px] text-warn-content" title={t('inspect.boundsHintLong')}>
            {t(status.boundsSource === 'cdp' ? 'inspect.boundsEstimated' : 'inspect.boundsFullscreen')}
          </span>
        )}
        <span className="ml-auto" />
        <DevtoolsButtons launcher={launcher} />
        <button
          onClick={() => { void onReenable().catch(() => {}); }}
          disabled={busy}
          title={t('inspect.reconnectHint')}
          className="inline-flex items-center gap-1 border border-border-strong rounded-lg px-2 py-1 text-xs text-content-muted hover:bg-surface-raised disabled:opacity-50"
        >
          ↻ {t('inspect.reconnect')}
        </button>
      </div>

      <DevtoolsLinkBox launcher={launcher} />

      {/* Package and URL on their own lines, in full — they identify the target
          and a WebView package/URL is often too long for the status row. */}
      {status?.package && (
        <div className="text-xs text-content-muted font-mono break-all">{status.package}</div>
      )}
      {status?.target?.url && (
        <div className="text-xs text-content-faint font-mono break-all" title={status.target.url}>{status.target.url}</div>
      )}

      {/* View tabs — DOM tree, element, console, storage. */}
      <div className="flex gap-1 border-b border-border-subtle flex-wrap">
        {([['dom', t('inspect.viewTree')], ['element', t('inspect.viewElement')], ['console', t('inspect.viewConsole')], ['storage', t('inspect.viewStorage')]] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setView(id)}
            className={`px-3 py-1.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              view === id ? 'border-accent-content text-content' : 'border-transparent text-content-muted hover:text-content'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Both views stay mounted — switching only toggles visibility, so the DOM
          tree keeps its expand/scroll/selection state when you pop into Element. */}
      <div hidden={view !== 'dom'}>
        <DomTree serial={serial} enabled={enabled} selectedPath={result?.path ?? null} onSelectPath={onSelectPath} onReenable={onReenable} reloadKey={reloadKey} />
      </div>
      <div hidden={view !== 'console'}>
        <ConsolePanel serial={serial} active={view === 'console'} />
      </div>
      <div hidden={view !== 'storage'}>
        <StoragePanel serial={serial} active={view === 'storage'} />
      </div>
      <div hidden={view !== 'element'} className="flex flex-col gap-3">
        {!node ? (
          <div className="text-content-muted text-sm bg-surface-raised rounded-lg px-3 py-6 text-center">
          {!pick
            ? t('inspect.controlHint')
            : error === 'no_element'
              ? t('inspect.noElement')
              : error && error !== 'no_webview'
                ? t('inspect.pickFailed')
                : t('inspect.ready')}
        </div>
      ) : (
        <>
          <div className="overflow-x-auto whitespace-nowrap text-xs font-mono text-content-muted border-b border-border-subtle pb-2">
            {node.crumb.map((c, i) => (
              <span key={i}>
                {i > 0 && <span className="opacity-40 px-1">›</span>}
                <span className={i === node.crumb.length - 1 ? 'text-content font-semibold' : ''}>{c}</span>
              </span>
            ))}
          </div>

          <div className="overflow-x-auto font-mono text-[13px] bg-surface-raised rounded-lg px-3 py-2">
            <span className="text-content-faint">&lt;</span>
            <span className="text-accent-content font-semibold">{node.tag}</span>
            {node.id && (
              <> <span className="text-content-muted">id</span><span className="text-content-faint">=</span><span className="text-content">&quot;{node.id}&quot;</span></>
            )}
            {node.classes.length > 0 && (
              <> <span className="text-content-muted">class</span><span className="text-content-faint">=</span><span className="text-content">&quot;{node.classes.join(' ')}&quot;</span></>
            )}
            <span className="text-content-faint">&gt;</span>
          </div>

          {(node.text || (node.value != null && node.value !== '')) && (
            <div className="flex flex-col gap-0.5 text-xs">
              {node.text && (
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-content-faint font-semibold mr-2">{t('inspect.text')}</span>
                  <span className="text-content break-words">{node.text}</span>
                </div>
              )}
              {node.value != null && node.value !== '' && (
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-content-faint font-semibold mr-2">{t('inspect.a11yValue')}</span>
                  <span className="font-mono text-content break-all">{node.value}</span>
                </div>
              )}
            </div>
          )}

          {/* All sections at once — Style (+ attributes), Box, Computed, Accessibility.
              auto-fit grid: side by side when wide, stacked when narrow. */}
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(220px,1fr))]">
            <section>
              <p className="text-[10px] text-content-faint uppercase tracking-wider font-semibold mb-1.5">{t('inspect.tabStyles')}</p>
              <KeyVals entries={STYLE_KEYS.filter((k) => node.computed[k]).map((k) => [k, node.computed[k]])} />
              <p className="text-[10px] text-content-faint uppercase tracking-wider font-semibold mb-1.5 mt-3">{t('inspect.attributes')}</p>
              {Object.keys(node.attrs).length === 0 ? (
                <p className="text-xs text-content-faint">{t('inspect.noAttributes')}</p>
              ) : (
                <KeyVals entries={Object.entries(node.attrs)} />
              )}
            </section>
            <section>
              <p className="text-[10px] text-content-faint uppercase tracking-wider font-semibold mb-1.5">{t('inspect.tabBox')}</p>
              {result && <BoxModel box={result.box} rect={result.rect} label={`${node.tag} ${result.rect?.cssW ?? '?'} × ${result.rect?.cssH ?? '?'}`} />}
            </section>
            <section>
              <p className="text-[10px] text-content-faint uppercase tracking-wider font-semibold mb-1.5">{t('inspect.tabComputed')}</p>
              <KeyVals entries={Object.entries(node.computed)} />
            </section>
            <section>
              <p className="text-[10px] text-content-faint uppercase tracking-wider font-semibold mb-1.5">{t('inspect.a11y')}</p>
              {node.a11y ? (
                <div className="space-y-2">
                  <KeyVals
                    entries={[
                      [t('inspect.a11yRole'), node.a11y.role ?? '—'],
                      [t('inspect.a11yName'), node.a11y.name ?? '—'],
                      ...(node.a11y.value ? ([[t('inspect.a11yValue'), node.a11y.value]] as [string, string][]) : []),
                    ]}
                  />
                  {node.a11y.ignored && <p className="text-[11px] text-warn-content">{t('inspect.a11yIgnored')}</p>}
                  {Object.keys(node.a11y.properties).length > 0 && (
                    <KeyVals entries={Object.entries(node.a11y.properties).map(([k, v]) => [k, String(v)] as [string, string])} />
                  )}
                </div>
              ) : (
                <p className="text-xs text-content-faint">{t('inspect.a11yNone')}</p>
              )}
            </section>
          </div>
        </>
        )}
      </div>
    </div>
  );
}

/** A two-column key/value list in a monospace grid — reused across the panes. */
function KeyVals({ entries }: { entries: [string, string][] }) {
  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-xs">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <span className="text-content-muted">{k}</span>
          <span className="text-content break-all">{v}</span>
        </div>
      ))}
    </div>
  );
}

/** The classic nested margin → padding → content box-model diagram. */
function BoxModel({ box, rect, label }: { box?: Record<string, number>; rect?: { cssW: number; cssH: number }; label: string }) {
  const t = useT();
  const b = box ?? {};
  const v = (n?: number) => (n ? Math.round(n) : 0);
  return (
    <div className="space-y-3">
      <div className="flex justify-center">
        <div className="text-center text-[10px] text-content-muted">
          <div className="rounded-md border border-dashed border-warn-border bg-warn-surface px-5 pt-4 pb-2">
            <span className="block text-left -mt-2 mb-1">margin · {v(b.mt)} {v(b.mr)} {v(b.mb)} {v(b.ml)}</span>
            <div className="rounded-md border border-dashed border-ok-border bg-ok-surface px-5 pt-4 pb-2">
              <span className="block text-left -mt-2 mb-1">padding · {v(b.pt)} {v(b.pr)} {v(b.pb)} {v(b.pl)}</span>
              <div className="rounded-sm bg-accent-surface text-accent-content font-mono px-4 py-2 font-semibold">
                {rect ? `${rect.cssW} × ${rect.cssH}` : '—'}
              </div>
            </div>
          </div>
        </div>
      </div>
      <p className="text-center text-[11px] text-content-muted">{t('inspect.sizeLabel')}: <span className="font-mono text-content">{label}</span></p>
    </div>
  );
}

/**
 * The page's DOM tree (Elements-style). Fetched once per enable; clicking a node
 * selects it (highlight on the preview + details in the Element tab). A node
 * selected on the preview is revealed here — its ancestors expand and it scrolls
 * into view — so picking and the tree stay in sync.
 */
function DomTree({ serial, enabled, selectedPath, onSelectPath, onReenable, reloadKey }: {
  serial: string;
  enabled: boolean;
  selectedPath: number[] | null;
  onSelectPath: (path: number[]) => void;
  onReenable: () => Promise<void>;
  reloadKey: number;
}) {
  const t = useT();
  const [tree, setTree] = useState<InspectTree | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);
  const [filter, setFilter] = useState('');
  const selRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    if (!enabled) return;
    setBusy(true);
    setErr(false);
    try {
      setTree(await deviceApi.webviewInspectTree(serial));
    } catch {
      // The CDP session may have died (the WebView navigated or was recreated).
      // Reconnect to the current foreground WebView and try once more.
      try {
        await onReenable();
        setTree(await deviceApi.webviewInspectTree(serial));
      } catch {
        setErr(true);
      }
    } finally {
      setBusy(false);
    }
  }, [serial, enabled, onReenable]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const selKey = selectedPath ? selectedPath.join('/') : null;

  // Filter: keys of nodes that match (by tag/#id/.class/text) and all their
  // ancestors (so a match stays visible in context). null = no filter.
  const { visibleKeys, matchKeys } = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q || !tree?.tree) return { visibleKeys: null as Set<string> | null, matchKeys: new Set<string>() };
    const vis = new Set<string>();
    const match = new Set<string>();
    const walk = (n: InspectTreeNode): boolean => {
      const key = n.path.join('/');
      const hay = `<${n.tag}${n.id ? '#' + n.id : ''}${n.cls.length ? '.' + n.cls.join('.') : ''}> ${n.text ?? ''}`.toLowerCase();
      const self = hay.includes(q);
      let childHit = false;
      for (const c of n.children ?? []) if (walk(c)) childHit = true;
      if (self) match.add(key);
      if (self || childHit) vis.add(key);
      return self || childHit;
    };
    walk(tree.tree);
    return { visibleKeys: vis, matchKeys: match };
  }, [filter, tree]);

  // Reveal the selected node: expand its ancestors, then scroll it into view.
  useEffect(() => {
    if (!selectedPath) return;
    setCollapsed((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (let i = 0; i < selectedPath.length; i++) next.delete(selectedPath.slice(0, i).join('/'));
      return next;
    });
    const id = setTimeout(() => selRef.current?.scrollIntoView({ block: 'nearest' }), 0);
    return () => clearTimeout(id);
  }, [selKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = useCallback((key: string) => {
    setCollapsed((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }, []);

  // Copy the whole tree as indented text (what's on screen), one click.
  const copy = useCallback(async () => {
    if (!tree?.tree) return;
    const lines: string[] = [];
    const walk = (n: InspectTreeNode, depth: number) => {
      const sel = '<' + n.tag + (n.id ? '#' + n.id : '') + (n.cls.length ? '.' + n.cls.join('.') : '') + '>';
      lines.push('  '.repeat(depth) + sel + (n.text ? ' ' + n.text : '') + (typeof n.more === 'number' ? ' …' + n.more : ''));
      for (const c of n.children ?? []) walk(c, depth + 1);
    };
    walk(tree.tree, 0);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable (non-secure context) */
    }
  }, [tree]);

  if (!enabled) return null;
  if (busy && !tree) return <p className="text-content-muted text-sm">{t('inspect.treeLoading')}</p>;
  if (err || !tree?.tree) {
    return (
      <div className="text-sm text-content-muted flex items-center gap-3">
        {t('inspect.treeError')}
        <button onClick={load} className="text-accent-content underline">{t('inspect.treeRefresh')}</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 min-h-0">
      <div className="flex items-center gap-2 text-xs text-content-muted">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('inspect.treeFilter')}
          className="flex-1 min-w-0 border border-border-strong bg-surface rounded px-2 py-1 text-xs text-content focus:outline-none focus:ring-2 focus:ring-brand-red"
        />
        {filter && (
          <button onClick={() => setFilter('')} title={t('tools.clear')} className="border border-border-strong rounded px-2 py-1 hover:bg-surface-raised">×</button>
        )}
        <button onClick={load} className="border border-border-strong rounded px-2 py-1 hover:bg-surface-raised">↻ {t('inspect.treeRefresh')}</button>
        <button onClick={copy} className="border border-border-strong rounded px-2 py-1 hover:bg-surface-raised">⧉ {copied ? t('inspect.copied') : t('inspect.copyTree')}</button>
      </div>
      <div className="flex items-center gap-2 text-[11px] text-content-faint">
        {visibleKeys && <span className="text-accent-content">{t('inspect.treeMatches', { n: String(matchKeys.size) })}</span>}
        {tree.truncated && <span className="text-warn-content">{t('inspect.treeTruncated')}</span>}
        <span className="ml-auto">{t('inspect.treeCount', { n: String(tree.count) })}</span>
      </div>
      <div className="font-mono text-xs overflow-auto max-h-[60vh] bg-surface-raised rounded-lg p-2">
        <TreeRow node={tree.tree} depth={0} selKey={selKey} selRef={selRef} collapsed={collapsed} onToggle={toggle} onSelect={onSelectPath} visibleKeys={visibleKeys} matchKeys={matchKeys} />
      </div>
    </div>
  );
}

function TreeRow({ node, depth, selKey, selRef, collapsed, onToggle, onSelect, visibleKeys, matchKeys }: {
  node: InspectTreeNode;
  depth: number;
  selKey: string | null;
  selRef: RefObject<HTMLDivElement | null>;
  collapsed: Set<string>;
  onToggle: (key: string) => void;
  onSelect: (path: number[]) => void;
  visibleKeys: Set<string> | null;
  matchKeys: Set<string>;
}) {
  const key = node.path.join('/');
  // While filtering, hide anything that is neither a match nor an ancestor of one.
  if (visibleKeys && !visibleKeys.has(key)) return null;
  const filtering = visibleKeys !== null;
  const kids = node.children ?? [];
  const hasKids = kids.length > 0;
  // When filtering, matched branches are forced open so hits are always visible.
  const isCollapsed = !filtering && collapsed.has(key);
  const selected = key === selKey;
  const isMatch = matchKeys.has(key);
  // On selection the row flips to a solid accent background, so the syntax colors
  // switch to white for contrast (otherwise the mid-tone colors vanish on it).
  const tagCls = selected ? 'text-white font-semibold' : 'text-accent-content font-semibold';
  const muteCls = selected ? 'text-white/85' : 'text-content-muted';
  const faintCls = selected ? 'text-white/70' : 'text-content-faint';
  return (
    <div>
      <div
        ref={selected ? selRef : undefined}
        onClick={() => onSelect(node.path)}
        className={`flex items-center gap-1 rounded px-1 py-0.5 cursor-pointer whitespace-nowrap ${selected ? 'bg-brand-navy' : isMatch ? 'bg-accent-surface' : 'hover:bg-surface'}`}
        style={{ paddingLeft: depth * 14 + 4 }}
      >
        {hasKids ? (
          <button onClick={(e) => { e.stopPropagation(); onToggle(key); }} className={`w-3.5 ${faintCls}`} aria-label="toggle">
            {isCollapsed ? '▸' : '▾'}
          </button>
        ) : (
          <span className={`w-3.5 text-center ${faintCls}`}>·</span>
        )}
        <span>
          <span className={faintCls}>&lt;</span>
          <span className={tagCls}>{node.tag}</span>
          {node.id && <span className={muteCls}> #{node.id}</span>}
          {node.cls.length > 0 && <span className={muteCls}>.{node.cls.join('.')}</span>}
          <span className={faintCls}>&gt;</span>
          {node.text && <span className={`${muteCls} italic`}> {node.text}</span>}
          {typeof node.more === 'number' && <span className={faintCls}> …{node.more}</span>}
        </span>
      </div>
      {hasKids && !isCollapsed && kids.map((c, i) => (
        <TreeRow key={i} node={c} depth={depth + 1} selKey={selKey} selRef={selRef} collapsed={collapsed} onToggle={onToggle} onSelect={onSelect} visibleKeys={visibleKeys} matchKeys={matchKeys} />
      ))}
    </div>
  );
}

/**
 * Console panel: the WebView's console / exception / log stream (polled while
 * visible) plus a REPL that runs JS in the page. Captures only from when the
 * inspector connected — reload the page to catch startup logs.
 */
function ConsolePanel({ serial, active }: { serial: string; active: boolean }) {
  const t = useT();
  const [entries, setEntries] = useState<InspectConsoleEntry[]>([]);
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    let stop = false;
    const tick = () =>
      deviceApi
        .webviewConsole(serial)
        .then((d) => { if (!stop) setEntries(d.entries); })
        .catch(() => {});
    tick();
    const h = setInterval(tick, 1500);
    return () => { stop = true; clearInterval(h); };
  }, [serial, active]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }); }, [entries.length]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const expr = input.trim();
    if (!expr) return;
    setInput('');
    try {
      const r = await deviceApi.webviewConsoleEval(serial, expr);
      setEntries((prev) => [
        ...prev,
        { level: 'input', text: expr, time: Date.now() },
        { level: r.isError ? 'error' : 'result', text: r.result, time: Date.now() },
      ]);
    } catch {
      setEntries((prev) => [...prev, { level: 'error', text: t('inspect.pickFailed'), time: Date.now() }]);
    }
  }

  const color = (lvl: string) =>
    lvl === 'error'
      ? 'text-danger-content'
      : lvl === 'warn' || lvl === 'warning'
        ? 'text-warn-content'
        : lvl === 'input'
          ? 'text-accent-content'
          : lvl === 'result'
            ? 'text-content'
            : 'text-content-muted';

  const clear = () => deviceApi.webviewConsoleClear(serial).then(() => setEntries([])).catch(() => {});

  return (
    <div className="flex flex-col gap-2 min-h-0">
      <div className="flex items-center gap-2 text-xs text-content-muted">
        <button onClick={clear} className="border border-border-strong rounded px-2 py-0.5 hover:bg-surface-raised">{t('inspect.consoleClear')}</button>
        <span className="ml-auto text-content-faint">{entries.length}</span>
      </div>
      <div className="font-mono text-xs overflow-auto max-h-[52vh] bg-surface-raised rounded-lg p-2 space-y-0.5">
        {entries.length === 0 ? (
          <p className="text-content-faint">{t('inspect.consoleEmpty')}</p>
        ) : (
          entries.map((e, i) => (
            <div key={i} className={`whitespace-pre-wrap break-words ${color(e.level)}`}>
              {e.level === 'input' ? '› ' : e.level === 'result' ? '‹ ' : ''}
              {e.text}
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>
      <form onSubmit={submit} className="flex gap-2">
        <input
          value={input}
          onChange={(ev) => setInput(ev.target.value)}
          placeholder={t('inspect.consolePlaceholder')}
          autoCapitalize="off"
          spellCheck={false}
          className="flex-1 min-w-0 font-mono border border-border-strong bg-surface rounded px-2 py-1 text-xs text-content focus:outline-none focus:ring-2 focus:ring-brand-red"
        />
        <button type="submit" className="bg-brand-navy text-white rounded px-3 py-1 text-xs font-medium">{t('inspect.consoleRun')}</button>
      </form>
    </div>
  );
}

/** One storage entry: key on top, value in a distinct box below (wraps/scrolls
 *  for long tokens), plus an optional meta line (cookie domain/flags). */
function StorageRow({ name, value, meta }: { name: string; value: string; meta?: string }) {
  const t = useT();
  return (
    <div className="border-b border-border-subtle last:border-0 py-1.5">
      <div className="font-mono text-[11px] text-accent-content break-all">{name}</div>
      <div className="font-mono text-xs text-content break-all bg-surface-raised rounded px-2 py-1 mt-0.5 max-h-28 overflow-auto">
        {value === '' ? <span className="text-content-faint">({t('inspect.storageEmptyVal')})</span> : value}
      </div>
      {meta ? <div className="text-[10px] text-content-faint mt-0.5 break-all">{meta}</div> : null}
    </div>
  );
}

/** Application/storage panel: localStorage, sessionStorage and cookies, with a reset. */
function StoragePanel({ serial, active }: { serial: string; active: boolean }) {
  const t = useT();
  const [data, setData] = useState<InspectStorage | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setBusy(true);
    deviceApi.webviewStorage(serial).then(setData).catch(() => {}).finally(() => setBusy(false));
  }, [serial]);

  useEffect(() => { if (active) load(); }, [active, load]);

  const clear = async () => {
    await deviceApi.webviewStorageClear(serial).catch(() => {});
    load();
  };

  if (!data) return <p className="text-content-muted text-sm">{busy ? t('common.loading') : '—'}</p>;

  const sect = (title: string, count: number, body: React.ReactNode) => (
    <section>
      <div className="flex items-baseline gap-2 mb-1.5">
        <span className="text-[11px] text-content uppercase tracking-wider font-semibold">{title}</span>
        <span className="text-[10px] text-content-faint tabular-nums">{count}</span>
      </div>
      {count === 0 ? <p className="text-xs text-content-faint">{t('inspect.storageEmpty')}</p> : body}
    </section>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 text-xs text-content-muted">
        <button onClick={load} className="border border-border-strong rounded px-2 py-0.5 hover:bg-surface-raised">↻ {t('inspect.treeRefresh')}</button>
        <button onClick={clear} className="border border-danger-border text-danger-content rounded px-2 py-0.5 hover:bg-danger-surface">{t('inspect.storageClear')}</button>
      </div>
      {sect('localStorage', Object.keys(data.local).length,
        <div>{Object.entries(data.local).map(([k, v]) => <StorageRow key={k} name={k} value={v} />)}</div>)}
      {sect('sessionStorage', Object.keys(data.session).length,
        <div>{Object.entries(data.session).map(([k, v]) => <StorageRow key={k} name={k} value={v} />)}</div>)}
      {sect(t('inspect.storageCookies'), data.cookies.length,
        <div>{data.cookies.map((c, i) => (
          <StorageRow
            key={i}
            name={c.name}
            value={c.value}
            meta={[
              c.domain + (c.path && c.path !== '/' ? c.path : ''),
              c.secure ? 'Secure' : null,
              c.httpOnly ? 'HttpOnly' : null,
              c.sameSite ? `SameSite=${c.sameSite}` : null,
            ].filter(Boolean).join(' · ')}
          />
        ))}</div>)}
    </div>
  );
}

function ToolsTab({ serial, audioEnabled, onAudioToggle, orientation, onRebooting }: {
  serial: string;
  audioEnabled: boolean;
  onAudioToggle: (enabled: boolean) => void;
  orientation: 'pion' | 'poziom' | null;
  /** Tell the parent a reboot has started — shows the overlay on the preview. */
  onRebooting: () => void;
}) {
  const t = useT();
  const settingsCtx = useSettingsOptional();
  const [text, setText] = useState('');
  // Default page for "Open URL" — an address from farm settings (usually the
  // internal builds portal). The field can be overridden; after opening it
  // resets to this value. Empty setting = field starts empty.
  const DEFAULT_URL = String(settingsCtx?.settings['apps.openUrlDefault'] ?? '');
  const [url, setUrl] = useState(DEFAULT_URL);
  const [urlError, setUrlError] = useState<string | null>(null);
  // Settings can arrive after this tab mounts (direct page load) — follow the default
  // unless the operator already typed something. Same fix as the iOS screen.
  const lastDefaultUrl = useRef(DEFAULT_URL);
  useEffect(() => {
    const previous = lastDefaultUrl.current;
    lastDefaultUrl.current = DEFAULT_URL;
    setUrl((current) => (current === previous ? DEFAULT_URL : current));
  }, [DEFAULT_URL]);
  const [clipboardText, setClipboardText] = useState('');
  const [clipboardFrom, setClipboardFrom] = useState('');
  const [rotateHint, setRotateHint] = useState<string | null>(null);
  const [sending, setSending] = useState('');
  /**
   * Whether the phone screen is dimmed — state kept locally, because the farm
   * doesn't read it from the phone (scrcpy takes a command, returns no state).
   * Defaults to "on": entering a phone remounts the panel, and a fresh preview
   * means a lit screen. A rare drift mid-session is fixed by one click.
   */
  const [screenDimmed, setScreenDimmed] = useState(false);
  // Device reboot with a mode choice (system / recovery / bootloader).
  const [showReboot, setShowReboot] = useState(false);
  const [rebootMode, setRebootMode] = useState<'system' | 'recovery' | 'bootloader'>('system');
  async function doReboot() {
    setShowReboot(false);
    setSending('reboot');
    onRebooting(); // overlay on the preview immediately, before the stream freezes
    try {
      await deviceApi.reboot(serial, rebootMode === 'system' ? undefined : rebootMode);
    } catch {
      // The phone drops off the bus during reboot — the error is often expected.
    } finally {
      setSending('');
    }
  }

  const KEY_GROUPS = [
    {
      label: t('tools.groupNavigation'),
      keys: [
        { label: `← ${t('tools.keyBack')}`, keycode: 4 },
        { label: `● ${t('tools.keyHome')}`, keycode: 3 },
        { label: `▢ ${t('tools.keyRecents')}`, keycode: 187 },
        { label: 'Menu', keycode: 82 },
      ],
    },
    {
      label: t('tools.groupInput'),
      keys: [
        { label: 'Enter', keycode: 66 },
        { label: 'Backspace', keycode: 67 },
        { label: 'Tab', keycode: 61 },
        { label: t('tools.keySpace'), keycode: 62 },
        { label: 'Escape', keycode: 111 },
      ],
    },
    {
      label: t('tools.groupArrows'),
      keys: [
        { label: '↑', keycode: 19 },
        { label: '↓', keycode: 20 },
        { label: '←', keycode: 21 },
        { label: '→', keycode: 22 },
      ],
    },
    {
      label: t('tools.groupHardware'),
      keys: [
        { label: 'Vol +', keycode: 24 },
        { label: 'Vol -', keycode: 25 },
        { label: t('tools.keyMute'), keycode: 164 },
        { label: t('tools.keyPower'), keycode: 26 },
        { label: t('tools.keyCamera'), keycode: 27 },
      ],
    },
  ];

  async function sendText(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setSending('text');
    try {
      await deviceApi.scrcpyText(serial, text);
      setText('');
    } catch (err) { notifyError(t('tools.errText'), err); }
    finally { setSending(''); }
  }

  async function sendKey(keycode: number) {
    setSending(`key-${keycode}`);
    try { await deviceApi.keyevent(serial, keycode); }
    catch (err) { notifyError(t('tools.errKey'), err); }
    finally { setSending(''); }
  }

  /**
   * We open the camera via an intent, not the KEYCODE_CAMERA key — on stock
   * Android/Pixel that key has no default handler and the button did nothing.
   * `key-27` as the `sending` state so the same button disables correctly.
   */
  async function openCamera() {
    setSending('key-27');
    try { await deviceApi.openCamera(serial); }
    catch (err) { notifyError(t('tools.errCamera'), err); }
    finally { setSending(''); }
  }

  async function openUrl(e: React.FormEvent) {
    e.preventDefault();
    // Same rules as the server: https:// only when no scheme is given, app links kept.
    const checked = normalizeOpenUrl(url);
    if (!checked.ok) {
      setUrlError(t(checked.reason === 'blocked_scheme' ? 'tools.urlBlocked' : 'tools.urlInvalid'));
      return;
    }
    setUrlError(null);
    setSending('url');
    try {
      await deviceApi.openUrl(serial, checked.url);
      setUrl(DEFAULT_URL);
    } catch (err) { notifyError(t('tools.errUrl'), err); }
    finally { setSending(''); }
  }

  async function getClipboard() {
    setSending('clip-get');
    try {
      const data = await deviceApi.getClipboard(serial);
      setClipboardFrom(data.text || t('tools.clipboardEmpty'));
    } catch { setClipboardFrom(t('tools.clipboardReadFailed')); }
    finally { setSending(''); }
  }

  async function setClipboard(e: React.FormEvent) {
    e.preventDefault();
    if (!clipboardText.trim()) return;
    setSending('clip-set');
    try {
      await deviceApi.scrcpyClipboard(serial, clipboardText);
      setClipboardText('');
    } catch (err) { notifyError(t('tools.errClipboard'), err); }
    finally { setSending(''); }
  }

  async function doRotate() {
    setSending('rotate');
    try {
      const result = await deviceApi.rotate(serial);
      // Rotation only works when the foreground app allows landscape — the home
      // screen usually doesn't. Without this info the click looks ineffective
      // for no reason.
      if (result && result.rotated === false) {
        setRotateHint(t('tools.rotateBlocked'));
      } else {
        setRotateHint(null);
      }
    } catch (err) {
      notifyError(t('tools.errRotate'), err);
    } finally {
      setSending('');
    }
  }

  /**
   * One toggle instead of two buttons: dims/wakes the screen depending on what
   * we last set. scrcpy modes: 0 = off, 2 = normal.
   */
  async function toggleScreen() {
    const toDim = !screenDimmed;
    setSending('screen');
    try {
      await deviceApi.screenPower(serial, toDim ? 0 : 2);
      setScreenDimmed(toDim);
    } catch (err) {
      notifyError(t('tools.errScreen'), err);
    } finally {
      setSending('');
    }
  }

  async function doPanels(action: 'notifications' | 'settings' | 'collapse') {
    setSending(`panel-${action}`);
    try { await deviceApi.panels(serial, action); }
    catch (err) { notifyError(t('control.panelFailed'), err); }
    finally { setSending(''); }
  }

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={showReboot}
        title={t('control.rebootTitle')}
        confirmLabel={t('control.reboot')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doReboot}
        onCancel={() => setShowReboot(false)}
      >
        <label className="block text-xs text-content-muted mb-1">{t('control.rebootMode')}</label>
        <select
          value={rebootMode}
          onChange={(e) => setRebootMode(e.target.value as 'system' | 'recovery' | 'bootloader')}
          className="w-full px-2 py-1.5 border border-border-strong rounded text-sm bg-surface text-content"
        >
          <option value="system">{t('control.rebootSystem')}</option>
          <option value="recovery">{t('control.rebootRecovery')}</option>
          <option value="bootloader">{t('control.rebootBootloader')}</option>
        </select>
        {rebootMode !== 'system' && (
          <p className="mt-2 text-warn-content text-xs leading-snug">{t('control.rebootWarn')}</p>
        )}
      </ConfirmDialog>

      {/* The most common input fields up top, side by side: URL on the left, text
          on the right. `min-w-0` on the inputs so they fit in narrower columns. */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <h3 className="text-sm font-medium text-content mb-2">{t('tools.openUrl')}</h3>
          <form onSubmit={openUrl} className="flex gap-2">
            <input
              type="text" inputMode="url" autoCapitalize="off" spellCheck={false}
              value={url} onChange={(e) => { setUrl(e.target.value); setUrlError(null); }}
              placeholder="https://example.com" disabled={sending === 'url'}
              aria-label={t('tools.openUrl')}
              aria-invalid={urlError ? true : undefined}
              aria-describedby={urlError ? 'open-url-error' : undefined}
              className={`flex-1 min-w-0 px-3 py-1.5 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-red ${urlError ? 'border-danger-border' : 'border-border-strong'}`}
            />
            {url && (
              <button type="button" onClick={() => setUrl('')} disabled={sending === 'url'}
                title={t('tools.clear')} aria-label={t('tools.clear')}
                className="px-2.5 py-1.5 border border-border-strong rounded-lg text-sm text-content-muted hover:bg-surface-raised disabled:opacity-50">
                ×
              </button>
            )}
            <button type="submit" disabled={sending === 'url' || !url.trim()}
              className="bg-brand-navy text-white px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50">
              {t('tools.open')}
            </button>
          </form>
          {urlError && <p id="open-url-error" className="mt-1 text-xs text-danger-content">{urlError}</p>}
        </div>
        <div>
          <h3 className="text-sm font-medium text-content mb-2">{t('tools.typeText')}</h3>
          <form onSubmit={sendText} className="flex gap-2">
            <input
              type="text" value={text} onChange={(e) => setText(e.target.value)}
              placeholder={t('tools.typePlaceholder')} disabled={sending === 'text'}
              className="flex-1 min-w-0 px-3 py-1.5 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-red"
            />
            <button type="submit" disabled={sending === 'text' || !text.trim()}
              className="bg-brand-navy text-white px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50">
              {t('tools.type')}
            </button>
          </form>
        </div>
      </div>

      {/* Quick keys — grouped */}
      <div>
        <h3 className="text-sm font-medium text-content mb-2">{t('tools.quickKeys')}</h3>
        <div className="grid grid-cols-2 gap-3">
          {KEY_GROUPS.map((group) => (
            <div key={group.label} className="bg-surface-raised rounded-lg p-2.5">
              <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{group.label}</p>
              <div className="flex flex-wrap gap-1">
                {group.keys.map((k) => (
                  <button
                    key={k.keycode}
                    onClick={() => (k.keycode === 27 ? openCamera() : sendKey(k.keycode))}
                    disabled={sending === `key-${k.keycode}`}
                    className="px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm"
                  >
                    {k.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Screenshot / recording — the most common QA action, right under the keys
          instead of at the bottom of the tab. */}
      <ScreenshotTab serial={serial} />

      {/* Device controls */}
      <div>
        <h3 className="text-sm font-medium text-content mb-2">{t('control.deviceControls')}</h3>
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-surface-raised rounded-lg p-2.5">
            <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('control.groupScreen')}</p>
            <div className="flex flex-wrap items-center gap-1">
              <button onClick={doRotate} disabled={!!sending}
                className="px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm">
                {t('control.rotate')}
              </button>
              {/* Current orientation right next to Rotate — a state label, not a
                  button; after a blocked rotation it shows portrait/landscape directly. */}
              {orientation && (
                <span className="self-center text-[11px] font-medium text-content-muted pl-0.5 pr-2">
                  {orientation === 'poziom' ? t('control.landscape') : t('control.portrait')}
                </span>
              )}
              {/* Consistent with "Sound": the label shows STATE (not action), and
                  the dimmed state highlights in navy — just like audio on. Screen
                  used to be an action without highlight, so the two similar buttons
                  behaved differently on click. */}
              <button onClick={toggleScreen} disabled={!!sending}
                title={t('control.screenOffHint')}
                className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors shadow-sm disabled:opacity-50 ${
                  screenDimmed
                    ? 'bg-brand-navy text-white border-brand-navy'
                    : 'bg-surface hover:bg-surface-raised text-content border-border-subtle'
                }`}>
                {screenDimmed ? t('control.screenOff') : t('control.screenOn')}
              </button>
              {/*
                Audio from the phone. The toggle lights navy when playing —
                otherwise after a click you can't tell if it worked at all, since
                a silent app and muted audio sound the same.
              */}
              <button onClick={() => onAudioToggle(!audioEnabled)}
                title={audioEnabled ? t('control.audioToggleOff') : t('control.audioToggleOn')}
                className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors shadow-sm ${
                  audioEnabled
                    ? 'bg-brand-navy text-white border-brand-navy'
                    : 'bg-surface hover:bg-surface-raised text-content border-border-subtle'
                }`}>
                {audioEnabled ? t('control.audioOn') : t('control.audioOff')}
              </button>
            </div>
            {/*
              Rotation only works when the foreground app allows landscape.
              Without this info the click looks ineffective for no reason — and
              that was a real complaint.
            */}
            {rotateHint && (
              <p className="text-[11px] text-warn-content mt-1.5 leading-snug">{rotateHint}</p>
            )}
          </div>
          <div className="bg-surface-raised rounded-lg p-2.5">
            <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('control.groupPanels')}</p>
            <div className="flex flex-wrap gap-1">
              <button onClick={() => doPanels('notifications')} disabled={!!sending}
                className="px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm">
                {t('control.notifications')}
              </button>
              <button onClick={() => doPanels('settings')} disabled={!!sending}
                className="px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm">
                {t('control.quickSettings')}
              </button>
              <button onClick={() => doPanels('collapse')} disabled={!!sending}
                className="px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm">
                {t('control.collapsePanels')}
              </button>
            </div>
          </div>
          <div className="bg-surface-raised rounded-lg p-2.5">
            <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('control.groupPower')}</p>
            <div className="flex flex-wrap gap-1">
              <button onClick={() => { setRebootMode('system'); setShowReboot(true); }} disabled={!!sending}
                title={t('control.rebootHint')}
                className="px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm">
                {t('control.reboot')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Clipboard */}
      <div>
        <h3 className="text-sm font-medium text-content mb-2">{t('tools.clipboard')}</h3>
        <div className="space-y-2">
          <div className="flex gap-2">
            <button onClick={getClipboard} disabled={!!sending}
              className="bg-surface-raised hover:bg-surface-raised text-content px-3 py-1.5 rounded text-xs font-medium disabled:opacity-50">
              {t('tools.clipboardRead')}
            </button>
            {clipboardFrom && (
              <span className="text-sm text-content-muted py-1.5 font-mono bg-surface-raised px-2 rounded">{clipboardFrom}</span>
            )}
          </div>
          <form onSubmit={setClipboard} className="flex gap-2">
            <input
              type="text" value={clipboardText} onChange={(e) => setClipboardText(e.target.value)}
              placeholder={t('tools.clipboardPlaceholder')} disabled={sending === 'clip-set'}
              className="flex-1 px-3 py-1.5 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-red"
            />
            <button type="submit" disabled={sending === 'clip-set' || !clipboardText.trim()}
              className="bg-brand-navy text-white px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50">
              {t('tools.clipboardSend')}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

/**
 * Whether the screenshot came out essentially black — a sign of a FLAG_SECURE
 * protected screen. We sample on a tiny canvas (12×24), returning false at the
 * first brighter pixel; a read error is treated as "non-empty" to avoid false alarms.
 */
async function isEmptyDump(blob: Blob): Promise<boolean> {
  try {
    const bitmap = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = 12;
    c.height = 24;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      bitmap.close();
      return false;
    }
    ctx.drawImage(bitmap, 0, 0, 12, 24);
    bitmap.close();
    const data = ctx.getImageData(0, 0, 12, 24).data;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.max(data[i], data[i + 1], data[i + 2]) >= 10) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Seconds → "m:ss" for the session-expiry countdown. */
function formatSec(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function formatXml(xml: string): string {
  let formatted = '';
  let indent = 0;
  // Split on > then < to get tags
  const parts = xml.replace(/>\s*</g, '>\n<').split('\n');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    // Closing tag or self-closing
    if (trimmed.startsWith('</')) {
      indent = Math.max(0, indent - 1);
    }
    formatted += '  '.repeat(indent) + trimmed + '\n';
    // Opening tag (not self-closing, not closing)
    if (trimmed.startsWith('<') && !trimmed.startsWith('</') && !trimmed.endsWith('/>') && !trimmed.startsWith('<?')) {
      indent++;
    }
  }
  return formatted;
}

/**
 * Whether something the preview will simulate was just ENABLED.
 *
 * Only enabling, because disabling starts simulating nothing. We read the color
 * correction values the way SurfaceFlinger does: zero means grayscale (Android
 * then applies a gray matrix), and positive values pick the type of color
 * vision deficiency.
 */
function enabledSimulation(
  key: string,
  value: unknown
): 'inversion' | 'grayscale' | 'colorBlindness' | null {
  if (key === 'colorInversion') return value === true ? 'inversion' : null;
  if (key === 'daltonizer') {
    if (typeof value !== 'number' || value < 0) return null;
    return value === 0 ? 'grayscale' : 'colorBlindness';
  }
  return null;
}

function AccessibilityTab({ serial, audioEnabled, onAudioToggle, soundFromTalkback, onSoundFromTalkback }: {
  serial: string;
  audioEnabled: boolean;
  onAudioToggle: (enabled: boolean) => void;
  /** Whether audio was enabled by the TalkBack prompt (held in the parent). */
  soundFromTalkback: boolean;
  onSoundFromTalkback: (v: boolean) => void;
}) {
  const t = useT();
  const [settings, setSettings] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [applying, setApplying] = useState('');
  const [uiTree, setUiTree] = useState<string | null>(null);
  // TalkBack audio prompt: 'on' (enable audio) or 'off' (disable). We also track
  // whether WE enabled the audio (via this prompt) — only then do we offer to
  // disable it, so we don't turn off audio someone enabled for another reason.
  const [soundPrompt, setSoundPrompt] = useState<null | 'on' | 'off'>(null);

  useEffect(() => { load(); }, []);

  async function load(showLoading = true) {
    if (showLoading) setLoading(true);
    try {
      const data = await deviceApi.getAccessibility(serial);
      setSettings(data);
      setLoadFailed(false);
    } catch {
      // Without this the tab sat on "Loading…" for ever when the provider failed.
      setLoadFailed(true);
    }
    finally { if (showLoading) setLoading(false); }
  }

  /**
   * Display size — unlike the rest, because it's not a toggle.
   *
   * The value depends on the phone's factory density, and resetting to default
   * is `wm density reset`, not a number. After saving we re-read the phone
   * (without the "loading" flicker), because only it tells us whether the
   * override actually took.
   */
  async function setScreenSize(multiplier: number) {
    setApplying('density');
    try {
      const physical = settings.physicalDensity ?? settings.density;
      await deviceApi.setAccessibility(
        serial,
        multiplier === 1 ? { resetDensity: true } : { density: Math.round(physical * multiplier) }
      );
      await load(false);
    } catch (err) { notifyError(t('a11y.applyFailed'), err); }
    finally { setApplying(''); }
  }

  async function apply(key: string, value: any) {
    setApplying(key);
    try {
      await deviceApi.setAccessibility(serial, { [key]: value });
      setSettings((s: any) => ({ ...s, [key]: value }));
      reportColorChange(enabledSimulation(key, value));
    } catch (err) { notifyError(t('a11y.applyFailed'), err); }
    finally { setApplying(''); }
  }

  async function dumpTree() {
    setApplying('dump');
    try {
      const data = await deviceApi.dumpAccessibilityTree(serial);
      setUiTree(data.xml);
    } catch (err) { notifyError(t('a11y.dumpFailed'), err); }
    finally { setApplying(''); }
  }

  async function resetAll() {
    setApplying('reset');
    try {
      await deviceApi.setAccessibility(serial, {
        fontScale: 1.0,
        resetDensity: true,
        colorInversion: false,
        highContrast: false,
        animationsDisabled: false,
        daltonizer: -1,
        darkMode: false,
        talkback: false,
      });
      await load();
    } catch (err) { notifyError(t('a11y.resetFailed'), err); }
    finally { setApplying(''); }
  }

  if (loading) return <p className="text-content-muted text-sm">{t('common.loading')}</p>;
  if (loadFailed || !settings) {
    return (
      <div className="rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-sm text-danger-content">
        <p>{t('a11y.loadFailed')}</p>
        <button onClick={() => load()} className="mt-1 text-xs font-medium underline underline-offset-2">
          {t('a11y.retry')}
        </button>
      </div>
    );
  }

  const FONT_SCALES = [0.85, 1.0, 1.15, 1.3, 1.5, 2.0];
  // Multipliers of the factory density — the same as Android's "Display size" screen.
  const SCREEN_SIZES = [
    { key: 'a11y.sizeSmall', multiplier: 0.85 },
    { key: 'a11y.sizeDefault', multiplier: 1 },
    { key: 'a11y.sizeLarge', multiplier: 1.15 },
    { key: 'a11y.sizeLargest', multiplier: 1.3 },
  ] as const;
  const HOLD_TIMES = [
    { label: t('a11y.systemDefault'), value: null },
    { label: '300 ms', value: 300 },
    { label: '500 ms', value: 500 },
    { label: '1500 ms', value: 1500 },
  ];
  const INTERACTION_TIMES = [
    { label: t('a11y.systemDefault'), value: null },
    { label: '30 s', value: 30000 },
    { label: '1 min', value: 60000 },
    { label: '2 min', value: 120000 },
  ];
  const physicalDensity = settings.physicalDensity ?? settings.density;
  const DALTONIZER_MODES = [
    { label: t('a11y.daltonizerOff'), value: -1 },
    { label: t('a11y.daltonizerDeuter'), value: 12 },
    { label: t('a11y.daltonizerProtan'), value: 11 },
    { label: t('a11y.daltonizerTritan'), value: 13 },
  ];

  return (
    <div className="space-y-5 overflow-y-auto">
      {/* Reset button */}
      <div className="flex justify-end">
        <RowAction tone="danger" onClick={resetAll} disabled={!!applying}>
          {t('a11y.resetAll')}
        </RowAction>
      </div>

      <ConfirmDialog
        open={soundPrompt !== null}
        title={t(soundPrompt === 'off' ? 'a11y.talkbackAudioOffTitle' : 'a11y.talkbackAudioTitle')}
        confirmLabel={t(soundPrompt === 'off' ? 'a11y.talkbackAudioOffConfirm' : 'a11y.talkbackAudioConfirm')}
        cancelLabel={t(soundPrompt === 'off' ? 'a11y.talkbackAudioOffCancel' : 'a11y.talkbackAudioCancel')}
        onConfirm={() => {
          if (soundPrompt === 'off') {
            onAudioToggle(false); // the effect in the parent clears the "ours" flag
          } else {
            onAudioToggle(true);
            onSoundFromTalkback(true);
          }
          setSoundPrompt(null);
        }}
        onCancel={() => {
          // Keeping audio when disabling TalkBack → it's no longer "ours".
          if (soundPrompt === 'off') onSoundFromTalkback(false);
          setSoundPrompt(null);
        }}
      >
        {t(soundPrompt === 'off' ? 'a11y.talkbackAudioOffBody' : 'a11y.talkbackAudioBody')}
      </ConfirmDialog>

      {/* TalkBack */}
      <ToggleRow
        label={t('a11y.talkback')}
        description={t('a11y.talkbackHint')}
        checked={settings.talkback}
        onChange={(v) => {
          apply('talkback', v);
          // Enabling the reader with audio off → offer to enable audio.
          if (v && !audioEnabled) setSoundPrompt('on');
          // Disabling the reader while WE enabled audio for it → offer to turn
          // it off (we don't touch audio enabled for another reason).
          else if (!v && audioEnabled && soundFromTalkback) setSoundPrompt('off');
        }}
        disabled={!!applying}
      />

      {/* Dark Mode */}
      <ToggleRow
        label={t('a11y.darkMode')}
        description={t('a11y.darkModeHint')}
        checked={settings.darkMode}
        onChange={(v) => apply('darkMode', v)}
        disabled={!!applying}
      />

      {/* Color Inversion */}
      <ToggleRow
        label={t('a11y.colorInversion')}
        description={t('a11y.colorInversionHint')}
        checked={settings.colorInversion}
        onChange={(v) => apply('colorInversion', v)}
        disabled={!!applying}
      />

      {/* High Contrast Text */}
      <ToggleRow
        label={t('a11y.highContrast')}
        description={t('a11y.highContrastHint')}
        checked={settings.highContrast}
        onChange={(v) => apply('highContrast', v)}
        disabled={!!applying}
      />

      {/* Disable Animations */}
      <ToggleRow
        label={t('a11y.disableAnimations')}
        description={t('a11y.disableAnimationsHint')}
        checked={settings.animationsDisabled}
        onChange={(v) => apply('animationsDisabled', v)}
        disabled={!!applying}
      />

      {/*
        Settings added for EN 301 549 / WCAG 2.2 — each maps to a real barrier,
        not just another toggle: bold text and display size (layout clipping),
        extra dim (contrast), captions (1.2.2/1.2.4), mono audio (one ear) and
        the timeouts (2.2.1).

        Magnification is deliberately absent, with no shortcut to phone settings
        either: the gesture can't be sent from the preview, because the
        accessibility input filter recognizes it and only sees a real digitizer
        (measured on a farm phone — SELinux blocks writing `/dev/input/event3`,
        `accessibility_magnification_activated` only mirrors state, and the
        shortcut targets / One UI tile don't take). A toggle or a settings button
        here would promise a remote feature that can't be used remotely.
      */}
      <ToggleRow
        label={t('a11y.boldText')}
        description={t('a11y.boldTextHint')}
        checked={!!settings.boldText}
        onChange={(v) => apply('boldText', v)}
        disabled={!!applying}
      />

      <ToggleRow
        label={t('a11y.extraDim')}
        description={t('a11y.extraDimHint')}
        checked={!!settings.extraDim}
        onChange={(v) => apply('extraDim', v)}
        disabled={!!applying}
      />

      <ToggleRow
        label={t('a11y.captions')}
        description={t('a11y.captionsHint')}
        checked={!!settings.captions}
        onChange={(v) => apply('captions', v)}
        disabled={!!applying}
      />

      <ToggleRow
        label={t('a11y.monoAudio')}
        description={t('a11y.monoAudioHint')}
        checked={!!settings.monoAudio}
        onChange={(v) => apply('monoAudio', v)}
        disabled={!!applying}
      />

      {/* Font Scale */}
      <div>
        <p className="text-sm font-medium text-content">{t('a11y.fontScale')}: {settings.fontScale}×</p>
        <p className="text-xs text-content-faint mb-2">{t('a11y.fontScaleHint')}</p>
        <div className="flex gap-1.5">
          {FONT_SCALES.map((s) => (
            <button key={s} onClick={() => apply('fontScale', s)} disabled={!!applying}
              className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                settings.fontScale === s
                  ? 'bg-brand-navy text-white border-brand-navy'
                  : 'bg-surface text-content border-border-strong hover:bg-surface-raised'
              } disabled:opacity-50`}>
              {s}x
            </button>
          ))}
        </div>
      </div>

      {/* Color Correction (Daltonizer) */}
      <div>
        <p className="text-sm font-medium text-content">{t('a11y.colorCorrection')}</p>
        <p className="text-xs text-content-faint mb-2">{t('a11y.colorCorrectionHint')}</p>
        <div className="flex flex-wrap gap-1.5">
          {DALTONIZER_MODES.map((m) => (
            <button key={m.value} onClick={() => apply('daltonizer', m.value)} disabled={!!applying}
              className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                settings.daltonizer === m.value
                  ? 'bg-brand-navy text-white border-brand-navy'
                  : 'bg-surface text-content border-border-strong hover:bg-surface-raised'
              } disabled:opacity-50`}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Display size */}
      <div>
        <p className="text-sm font-medium text-content">
          {t('a11y.displaySize')}: {settings.density} dpi
          {settings.densityOverridden ? '' : ` (${t('a11y.sizeDefault').toLowerCase()})`}
        </p>
        <p className="text-xs text-content-faint mb-2">{t('a11y.displaySizeHint')}</p>
        <div className="flex flex-wrap gap-1.5">
          {SCREEN_SIZES.map(({ key, multiplier }) => {
            const target = Math.round(physicalDensity * multiplier);
            const selected =
              multiplier === 1 ? !settings.densityOverridden : settings.density === target;
            return (
              <button key={key} onClick={() => setScreenSize(multiplier)} disabled={!!applying}
                className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                  selected
                    ? 'bg-brand-navy text-white border-brand-navy'
                    : 'bg-surface text-content border-border-strong hover:bg-surface-raised'
                } disabled:opacity-50`}>
                {t(key)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Long-press duration */}
      <div>
        <p className="text-sm font-medium text-content">{t('a11y.longPress')}</p>
        <p className="text-xs text-content-faint mb-2">{t('a11y.longPressHint')}</p>
        <div className="flex flex-wrap gap-1.5">
          {HOLD_TIMES.map(({ label, value }) => (
            <button key={label} onClick={() => apply('longPressTimeout', value)} disabled={!!applying}
              className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                (settings.longPressTimeout ?? null) === value
                  ? 'bg-brand-navy text-white border-brand-navy'
                  : 'bg-surface text-content border-border-strong hover:bg-surface-raised'
              } disabled:opacity-50`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Interaction timeout */}
      <div>
        <p className="text-sm font-medium text-content">{t('a11y.interactionTimeout')}</p>
        <p className="text-xs text-content-faint mb-2">{t('a11y.interactionTimeoutHint')}</p>
        <div className="flex flex-wrap gap-1.5">
          {INTERACTION_TIMES.map(({ label, value }) => (
            <button key={label} onClick={() => apply('interactionTimeout', value)} disabled={!!applying}
              className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                (settings.interactionTimeout ?? null) === value
                  ? 'bg-brand-navy text-white border-brand-navy'
                  : 'bg-surface text-content border-border-strong hover:bg-surface-raised'
              } disabled:opacity-50`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* UI Tree Dump */}
      <div>
        <div className="flex items-center gap-2 mb-2">
          <p className="text-sm font-medium text-content">{t('a11y.uiTree')}</p>
          <button onClick={dumpTree} disabled={!!applying}
            className="bg-brand-navy text-white px-3 py-1 rounded text-xs font-medium disabled:opacity-50">
            {applying === 'dump' ? '…' : t('a11y.dump')}
          </button>
        </div>
        {uiTree && (
          <pre className="bg-term-bg text-term-ok text-[10px] leading-4 p-3 rounded-lg max-h-96 overflow-auto font-mono whitespace-pre-wrap">
            {formatXml(uiTree)}
          </pre>
        )}
      </div>
    </div>
  );
}

function ToggleRow({ label, description, checked, onChange, disabled }: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled: boolean;
}) {
  return (
    /*
      `gap-4` and `min-w-0` on the description, `shrink-0` on the switch.

      Without it the switch is a normal flex item and yields space to the text
      next to it: fine at 40px for a short description, but a long one (TalkBack
      has a whole paragraph) squeezed it to 16.8px, with the knob sticking out of
      the track — making it look unlike every other switch in the same list.
    */
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-content">{label}</p>
        <p className="text-xs text-content-faint">{description}</p>
      </div>
      {/*
        `role="switch"` with `aria-checked` and a name: without it the screen
        reader just announces "button", with no idea what it's for or whether
        it's on. Especially unacceptable in an accessibility-testing tool.
      */}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        disabled={disabled}
        className={`relative shrink-0 w-10 h-5 rounded-full transition-colors ${
          checked ? 'bg-brand-navy' : 'bg-border-strong'
        } disabled:opacity-50`}
      >
        {/* The knob sits on the colored track, not the theme surface — white
            stays white in both themes. */}
        <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${
          checked ? 'left-5' : 'left-0.5'
        }`} />
      </button>
    </div>
  );
}

function AppsTab({ serial }: { serial: string }) {
  const t = useT();
  const settingsCtx = useSettingsOptional();
  const [apps, setApps] = useState<string[]>([]);
  const [appVersions, setAppVersions] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [acting, setActing] = useState('');
  const [installing, setInstalling] = useState(false);
  /** Package awaiting uninstall confirmation (null = dialog closed). */
  const [pkgToRemove, setPkgToRemove] = useState<string | null>(null);
  /** Install error message shown in the app dialog (not a native alert). */
  const [installError, setInstallError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { loadApps(); }, []);

  async function loadApps() {
    setLoading(true);
    try {
      const data = await deviceApi.listApps(serial);
      // A missing list should give an empty tab, not an exception that kills the whole panel.
      setApps(data.apps ?? []);
      setAppVersions(data.appVersions ?? {});
    } catch { setApps([]); }
    finally { setLoading(false); }
  }

  // Build variant from the package suffix (UAT/QA/storybook) — a tester needs to
  // know whether it's UAT, QA or storybook, which the bare id doesn't say outright.
  function buildVariant(pkg: string): string | null {
    const p = pkg.toLowerCase();
    if (p.includes('storybook')) return 'STORYBOOK';
    if (p.includes('quality')) return 'QUALITY';
    if (p.includes('uat')) return 'UAT';
    return null;
  }

  // Install an APK from this tab (same route as drag&drop on the preview) —
  // swapping builds is a tester's core loop, previously hidden in the preview.
  async function installApk(file: File) {
    if (!file.name.endsWith('.apk')) { setInstallError(t('control.apkOnly')); return; }
    setInstalling(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const token = getToken();
      const res = await fetch(`/api/v1/devices/${serial}/install`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      if (!res.ok) throw new Error('install failed');
      await loadApps();
    } catch { setInstallError(t('apps.installFailed')); }
    finally { setInstalling(false); }
  }

  async function launch(pkg: string) {
    setActing(pkg);
    try { await deviceApi.launchApp(serial, pkg); }
    catch (err) { notifyError(t('apps.launchFailed'), err); }
    finally { setActing(''); }
  }

  function uninstall(pkg: string) {
    setPkgToRemove(pkg);
  }
  async function doUninstall() {
    const pkg = pkgToRemove;
    if (!pkg) return;
    setPkgToRemove(null);
    setActing(pkg);
    try {
      await deviceApi.uninstallApp(serial, pkg);
      setApps((a) => a.filter((p) => p !== pkg));
    } catch (err) { notifyError(t('apps.uninstallFailed'), err); }
    finally { setActing(''); }
  }

  // Pinned apps at the very top of the list — configured in farm settings
  // ("Apps pinned to top"). The rest keep the phone's order (V8's sort is
  // stable). Empty = pin nothing.
  const pinnedTop = Array.isArray(settingsCtx?.settings['apps.pinned'])
    ? (settingsCtx!.settings['apps.pinned'] as string[])
    : [];
  const isPinned = (p: string) => pinnedTop.some((prefix) => p.startsWith(prefix));
  const filtered = apps
    .filter((a) => !filter || a.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)));

  return (
    <div className="flex flex-col h-full">
      {/* Install error in the app dialog (single button), not a native alert. */}
      <ConfirmDialog
        open={installError != null}
        title={t('apps.installFailedTitle')}
        confirmLabel={t('common.close')}
        onConfirm={() => setInstallError(null)}
        onCancel={() => setInstallError(null)}
      >
        {installError}
      </ConfirmDialog>
      <ConfirmDialog
        open={pkgToRemove != null}
        title={t('apps.uninstall')}
        confirmLabel={t('apps.uninstall')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doUninstall}
        onCancel={() => setPkgToRemove(null)}
      >
        {pkgToRemove && (() => {
          const war = buildVariant(pkgToRemove);
          return (
            <>
              <p>{t('apps.confirmUninstall')}</p>
              <p className="mt-1 flex items-center gap-1.5 font-mono text-xs text-content break-all">
                {pkgToRemove}
                {war && <span className="shrink-0 text-[10px] font-semibold bg-warn-surface text-warn-content px-1.5 py-0.5 rounded">{war}</span>}
              </p>
              {/* A hardened build holds the device binding — uninstalling it clears that. */}
              {war && <p className="mt-2 text-warn-content">{t('apps.confirmUninstallWarn')}</p>}
            </>
          );
        })()}
      </ConfirmDialog>
      <div className="flex items-center gap-2 mb-3 flex-shrink-0">
        <input
          type="search" value={filter} onChange={(e) => setFilter(e.target.value)}
          placeholder={t('apps.filter')}
          className="flex-1 px-3 py-1.5 border border-border-strong rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-red"
        />
        <input ref={fileRef} type="file" accept=".apk" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) installApk(f); e.target.value = ''; }} />
        <button onClick={() => fileRef.current?.click()} disabled={installing}
          className="border border-border-strong text-content px-3 py-1.5 rounded-lg text-xs font-medium hover:bg-surface-raised disabled:opacity-50">
          {installing ? t('apps.installing') : t('apps.install')}
        </button>
        <button onClick={loadApps} disabled={loading}
          className="bg-brand-navy text-white px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50">
          {loading ? '…' : t('control.refresh')}
        </button>
        <span className="text-xs text-content-faint">{t('apps.count', { count: filtered.length })}</span>
      </div>

      <div className="flex-1 overflow-y-auto min-h-0 space-y-0.5">
        {filtered.map((pkg, i) => {
          const pinned = isPinned(pkg);
          // Divider after the last pinned and before the first regular one — shows
          // where the priority (pinned apps) section ends.
          const divider = i > 0 && !pinned && isPinned(filtered[i - 1]);
          return (
            <div key={pkg}>
              {divider && <div className="border-t border-border-subtle my-1" />}
              <div className="flex items-center justify-between gap-2 py-1.5 px-2 hover:bg-surface-raised rounded">
                <span className="flex items-center gap-2 min-w-0">
                  {(() => {
                    const war = pinned ? buildVariant(pkg) : null;
                    if (war) return <span className="shrink-0 text-[10px] font-semibold bg-warn-surface text-warn-content px-1.5 py-0.5 rounded">{war}</span>;
                    if (pinned) return <span className="shrink-0 text-[10px] font-medium bg-info-surface text-info-content px-1.5 py-0.5 rounded">{t('apps.pinned')}</span>;
                    return null;
                  })()}
                  <span className="text-sm font-mono text-content truncate">{pkg}</span>
                  {appVersions[pkg] != null && (
                    <span className="shrink-0 text-[11px] text-content-faint">v{appVersions[pkg]}</span>
                  )}
                </span>
                {/* Actions always visible — hover-only was untappable on touch
                    and poorly discoverable. */}
                <div className="flex gap-1 shrink-0">
                  <button
                    onClick={() => launch(pkg)}
                    disabled={acting === pkg}
                    className="px-2 py-0.5 bg-ok-surface hover:bg-ok-border text-ok-content rounded text-xs font-medium disabled:opacity-50"
                  >
                    {t('apps.launch')}
                  </button>
                  <button
                    onClick={() => uninstall(pkg)}
                    disabled={acting === pkg}
                    className="px-2 py-0.5 bg-danger-surface hover:bg-danger-border text-danger-content rounded text-xs font-medium disabled:opacity-50"
                  >
                    {t('apps.uninstall')}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        {!loading && filtered.length === 0 && (
          <p className="text-content-faint text-sm py-4 text-center">{t('apps.none')}</p>
        )}
      </div>
    </div>
  );
}

function ShellTab({ serial, canControl }: { serial: string; canControl: boolean }) {
  const t = useT();
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<{ cmd: string; output: string }[]>([]);
  const [running, setRunning] = useState(false);
  const outputRef = useRef<HTMLDivElement>(null);

  async function runCommand(e: React.FormEvent) {
    e.preventDefault();
    if (!command.trim() || running) return;
    setRunning(true);
    try {
      const data = await deviceApi.shell(serial, command);
      setHistory((h) => [...h, { cmd: command, output: data.output }]);
      setCommand('');
      setTimeout(() => outputRef.current?.scrollTo(0, outputRef.current.scrollHeight), 50);
    } catch (err: any) {
      setHistory((h) => [...h, { cmd: command, output: `Error: ${err.message}` }]);
    } finally {
      setRunning(false);
    }
  }

  if (!canControl) {
    return <p className="text-content-muted">{t('shell.acquireFirst')}</p>;
  }

  return (
    <div className="flex flex-col h-full">
      <div ref={outputRef} className="flex-1 bg-term-bg text-term-ok font-mono text-xs p-3 rounded-lg overflow-y-auto mb-3 min-h-0">
        {history.length === 0 && <p className="text-term-muted">{t('shell.empty')}</p>}
        {history.map((entry, i) => (
          <div key={i} className="mb-2">
            <div className="text-term-info">$ {entry.cmd}</div>
            <pre className="whitespace-pre-wrap text-term-text">{entry.output}</pre>
          </div>
        ))}
      </div>
      <form onSubmit={runCommand} className="flex gap-2 flex-shrink-0">
        <input
          type="text" value={command} onChange={(e) => setCommand(e.target.value)}
          placeholder="ls /sdcard" disabled={running}
          className="flex-1 px-3 py-1.5 border border-border-strong rounded-lg font-mono text-sm focus:outline-none focus:ring-2 focus:ring-brand-red"
        />
        <button type="submit" disabled={running || !command.trim()}
          className="bg-brand-navy text-white px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50">
          {running ? '...' : t('shell.run')}
        </button>
      </form>
    </div>
  );
}

function LogcatTab({ serial }: { serial: string }) {
  const t = useT();
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [count, setCount] = useState(50);

  async function loadLogcat() {
    setLoading(true);
    try {
      const data = await deviceApi.logcat(serial, count);
      setLines(data.lines);
    } catch { setLines([t('logcat.loadFailed')]); }
    finally { setLoading(false); }
  }

  useEffect(() => { loadLogcat(); }, []);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 mb-2 flex-shrink-0">
        <select value={count} onChange={(e) => setCount(Number(e.target.value))}
          className="px-2 py-1 border border-border-strong rounded text-xs">
          {[50, 100, 500].map((n) => (
            <option key={n} value={n}>{t('logcat.lines', { n })}</option>
          ))}
        </select>
        <button onClick={loadLogcat} disabled={loading}
          className="bg-brand-navy text-white px-3 py-1 rounded text-xs font-medium disabled:opacity-50">
          {loading ? '...' : t('files.refresh')}
        </button>
      </div>
      <div className="flex-1 bg-term-bg text-term-muted font-mono text-[10px] leading-4 p-3 rounded-lg overflow-y-auto min-h-0">
        {lines.map((line, i) => (
          <div key={i} className={
            line.includes(' E/') ? 'text-term-err' :
            line.includes(' W/') ? 'text-term-warn' :
            line.includes(' I/') ? 'text-term-ok' : ''
          }>{line}</div>
        ))}
      </div>
    </div>
  );
}

function SmsTab({ serial }: { serial: string }) {
  const t = useT();
  const [messages, setMessages] = useState<{ address: string; body: string; date: number }[]>([]);
  const [loading, setLoading] = useState(false);
  const [errState, setErrState] = useState<'none' | 'disabled' | 'failed'>('none');
  const [copiedKey, setCopiedKey] = useState<number | null>(null);

  async function load() {
    setLoading(true); setErrState('none');
    try {
      setMessages((await deviceApi.getSms(serial)).messages);
    } catch (e) {
      setErrState((e as { status?: number })?.status === 403 ? 'disabled' : 'failed');
      setMessages([]);
    } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 mb-2 flex-shrink-0">
        <p className="text-xs text-content-faint">{t('control.smsHint')}</p>
        <button onClick={() => void load()} disabled={loading}
          className="bg-brand-navy text-white px-3 py-1 rounded text-xs font-medium disabled:opacity-50 shrink-0">
          {loading ? '…' : t('control.smsRefresh')}
        </button>
      </div>
      {errState === 'disabled' && <p className="text-sm text-warn-content">{t('control.smsDisabled')}</p>}
      {errState === 'failed' && <p className="text-sm text-danger-content">{t('control.smsFailed')}</p>}
      {errState === 'none' && !loading && messages.length === 0 && (
        <p className="text-sm text-content-muted">{t('control.smsEmpty')}</p>
      )}
      <ul className="flex-1 overflow-y-auto min-h-0 space-y-2">
        {messages.map((m, i) => {
          // Highlight the first 4–8 digit run as a likely OTP code.
          const code = m.body.match(/\b(\d{4,8})\b/)?.[1];
          return (
            <li key={i} className="border border-border-subtle rounded-lg p-2">
              <div className="flex items-center justify-between gap-2 text-xs text-content-faint">
                <span className="font-medium text-content truncate">{m.address || '—'}</span>
                <span className="shrink-0">{m.date ? new Date(m.date).toLocaleString() : ''}</span>
              </div>
              <p className="text-sm text-content mt-1 whitespace-pre-wrap break-words">{m.body}</p>
              {code && (
                <button
                  onClick={() => void navigator.clipboard?.writeText(code).then(() => {
                    setCopiedKey(i); setTimeout(() => setCopiedKey(null), 1500);
                  })}
                  className="mt-1 text-xs px-2 py-0.5 rounded bg-surface-raised text-content hover:bg-surface">
                  {copiedKey === i ? t('control.smsCopied') : `${t('control.smsCopyCode')}: ${code}`}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ScreenshotTab({ serial }: { serial: string }) {
  const t = useT();
  const [emptyDump, setEmptyDump] = useState(false);
  const [screenshotLoading, setScreenshotLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingLoading, setRecordingLoading] = useState(false);
  // The limit comes from the server after start: it depends both on the farm
  // setting and on what this particular Android allows.
  const [recordLimit, setRecordLimit] = useState<number | null>(null);

  async function takeScreenshot() {
    setScreenshotLoading(true);
    setEmptyDump(false);
    try {
      const blob = await deviceApi.screenshot(serial);
      // A protected screen (FLAG_SECURE) gives a black screenshot — we warn
      // before it ends up in a report as "empty".
      setEmptyDump(await isEmptyDump(blob));
      // No preview in the tile (it bloated the layout) — we download the PNG
      // right away, like a recording after stopping.
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `screenshot-${serial}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) { notifyError(t('screenshot.failed'), err); }
    finally { setScreenshotLoading(false); }
  }

  async function startRecording() {
    setRecordingLoading(true);
    try {
      const { maxDuration } = await deviceApi.startRecording(serial);
      setRecordLimit(maxDuration);
      setRecording(true);
    } catch (err) { notifyError(t('recording.startFailed'), err); }
    finally { setRecordingLoading(false); }
  }

  async function stopRecording() {
    setRecordingLoading(true);
    try {
      const blob = await deviceApi.stopRecording(serial);
      setRecording(false);
      // Download MP4
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `recording-${serial}-${new Date().toISOString().replace(/[:.]/g, '-')}.mp4`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) { notifyError(t('recording.stopFailed'), err); }
    finally { setRecordingLoading(false); }
  }

  return (
    // Two module tiles, consistent with Quick keys / Device controls: uppercase
    // label + compact content. `items-start`, but both are short, so there's no
    // dead space like the old h3 sections had.
    <div className="grid grid-cols-2 gap-3 items-start">
      {/* Screenshot */}
      <div className="bg-surface-raised rounded-lg p-2.5">
        <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('screenshot.title')}</p>
        <button onClick={takeScreenshot} disabled={screenshotLoading}
          className="bg-brand-navy text-white px-2.5 py-1 rounded text-xs font-medium disabled:opacity-50">
          {screenshotLoading ? t('screenshot.capturing') : t('screenshot.take')}
        </button>
        {emptyDump ? (
          <p className="text-[11px] text-warn-content mt-1.5 leading-snug">{t('screenshot.protected')}</p>
        ) : (
          <p className="text-[11px] text-content-faint mt-1.5 leading-snug">{t('screenshot.hint')}</p>
        )}
      </div>

      {/* Recording */}
      <div className="bg-surface-raised rounded-lg p-2.5">
        <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('recording.title')}</p>
        <div className="flex items-center gap-2 flex-wrap">
          {!recording ? (
            <button onClick={startRecording} disabled={recordingLoading}
              className="bg-brand-red hover:bg-brand-red-dark text-white px-2.5 py-1 rounded text-xs font-medium disabled:opacity-50 flex items-center gap-1">
              {/* Dot on the red button — deliberately white in both themes. */}
              <span className="w-2 h-2 bg-white rounded-full" />
              {recordingLoading ? t('recording.starting') : t('recording.start')}
            </button>
          ) : (
            <button onClick={stopRecording} disabled={recordingLoading}
              className="bg-term-bg hover:bg-term-raised text-term-text px-2.5 py-1 rounded text-xs font-medium disabled:opacity-50 flex items-center gap-1">
              <span className="w-2 h-2 bg-term-err rounded-full animate-pulse" />
              {recordingLoading ? t('recording.saving') : t('recording.stop')}
            </button>
          )}
          {recording && (
            <span className="text-xs text-danger-content animate-pulse">
              {t('recording.inProgress', {
                minutes: String(Math.round((recordLimit ?? 180) / 60)),
              })}
            </span>
          )}
        </div>
        <p className="text-[11px] text-content-faint mt-1.5 leading-snug">{t('recording.hint')}</p>
      </div>
    </div>
  );
}

function DeviceInfoTab({ serial, isAdmin }: { serial: string; isAdmin?: boolean }) {
  const t = useT();
  const [info, setInfo] = useState<any>(null);
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState('');
  const [deviceData, setDeviceData] = useState<any>(null);
  const [customName, setCustomName] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { loadInfo(); loadDevice(); }, []);

  async function loadInfo() {
    setLoading(true);
    try {
      setInfo(await deviceApi.getInfo(serial));
      setRefreshedAt(new Date());
    }
    catch { setInfo(null); }
    finally { setLoading(false); }
  }

  async function loadDevice() {
    try {
      const data = await deviceApi.get(serial);
      setDeviceData(data.device);
      setCustomName(data.device.metadata?.customName || '');
    } catch {}
  }

  async function saveName() {
    setSaving(true);
    try {
      await deviceApi.update(serial, { customName });
      await loadDevice();
    } catch (err) { notifyError(t('control.saveNameFailed'), err); }
    finally { setSaving(false); }
  }

  async function addTag() {
    const tag = tagInput.trim();
    if (!tag || !deviceData) return;
    const tags = [...(deviceData.tags || []), tag];
    setSaving(true);
    try {
      await deviceApi.update(serial, { tags });
      setTagInput('');
      await loadDevice();
    } catch (err) { notifyError(t('control.tagFailed'), err); }
    finally { setSaving(false); }
  }

  async function removeTag(tag: string) {
    if (!deviceData) return;
    const tags = (deviceData.tags || []).filter((t: string) => t !== tag);
    try {
      await deviceApi.update(serial, { tags });
      await loadDevice();
    } catch (err) { notifyError(t('control.tagFailed'), err); }
  }

  async function toggleWifi() {
    if (!info) return;
    setToggling('wifi');
    try {
      await deviceApi.setWifi(serial, !info.network?.wifi);
      await loadInfo();
    } catch (err) { notifyError(t('control.wifiFailed'), err); }
    finally { setToggling(''); }
  }

  async function toggleBluetooth() {
    if (!info) return;
    setToggling('bt');
    try {
      await deviceApi.setBluetooth(serial, !info.network?.bluetooth);
      await loadInfo();
    } catch (err) { notifyError(t('control.btFailed'), err); }
    finally { setToggling(''); }
  }

  if (loading) return <p className="text-sm text-content-muted">{t('common.loading')}</p>;
  if (!info) return <p className="text-sm text-danger-content">{t('control.infoFailed')}</p>;

  const bat = info.battery;
  const mem = info.memory;
  const disk = info.disk;
  // Thresholds from the existing health logic: a hot battery and a full disk are
  // real obstacles to testing (instability, failed APK sideload).
  const batteryHot = typeof bat?.temperature === 'number' && bat.temperature >= 40;
  const diskFull = typeof disk?.usedPercent === 'number' && disk.usedPercent >= 90;
  const cards = (deviceData?.sim?.slots ?? []).filter((s: any) => s.present);

  return (
    <div className="space-y-5">
      {/* Custom name & Tags — admin only */}
      {isAdmin && <div>
        <h3 className="text-sm font-semibold text-content mb-2">{t('control.deviceLabel')}</h3>
        <div className="flex gap-2 mb-2">
          <input
            type="text" value={customName} onChange={(e) => setCustomName(e.target.value)}
            placeholder={t('control.customNamePlaceholder')}
            className="flex-1 px-2 py-1 border border-border-strong rounded text-sm focus:outline-none focus:ring-1 focus:ring-brand-red"
          />
          <button onClick={saveName} disabled={saving}
            className="bg-brand-navy text-white px-3 py-1 rounded text-xs font-medium disabled:opacity-50">
            {t('common.save')}
          </button>
        </div>

        <div className="flex flex-wrap gap-1 items-center">
          {deviceData?.tags?.map((tag: string) => (
            <span key={tag} className="inline-flex items-center gap-1 text-xs bg-info-surface text-info-content px-2 py-0.5 rounded">
              {tag}
              <button onClick={() => removeTag(tag)} className="text-accent-content hover:text-danger-content ml-0.5">&times;</button>
            </span>
          ))}
          <form onSubmit={(e) => { e.preventDefault(); addTag(); }} className="inline-flex gap-1">
            <input
              type="text" value={tagInput} onChange={(e) => setTagInput(e.target.value)}
              placeholder={t('control.addTag')}
              className="w-24 px-2 py-0.5 border border-border-subtle rounded text-xs focus:outline-none focus:ring-1 focus:ring-brand-red"
            />
            <button type="submit" disabled={!tagInput.trim()}
              className="text-xs text-info-content hover:text-info-content disabled:opacity-30">+</button>
          </form>
        </div>
      </div>}

      {isAdmin && <hr className="border-border-subtle" />}

      {/* Battery */}
      <div>
        <h3 className="text-sm font-semibold text-content mb-2">{t('control.sectionBattery')}</h3>
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-surface-raised rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-content">{bat.level}%</div>
            <div className="text-[10px] text-content-faint uppercase">{t('control.batteryLevel')}</div>
          </div>
          <div className="bg-surface-raised rounded-lg p-3 text-center">
            <div className={`text-lg font-bold ${batteryHot ? 'text-danger-content' : 'text-content'}`}>{bat.temperature}°C</div>
            <div className="text-[10px] text-content-faint uppercase">{t('control.batteryTempShort')}</div>
          </div>
          <div className="bg-surface-raised rounded-lg p-3 text-center">
            <div className="text-lg font-bold text-content">{bat.powered ? t('health.charging') : t('health.onBattery')}</div>
            <div className="text-[10px] text-content-faint uppercase">{t('control.batteryStatus')}</div>
          </div>
        </div>
        <div className="mt-2 h-2 bg-surface-raised rounded-full overflow-hidden">
          <div className={`h-full rounded-full ${bat.level > 20 ? 'bg-ok-content' : 'bg-danger-content'}`} style={{ width: `${bat.level}%` }} />
        </div>
        {batteryHot && <p className="text-[11px] text-warn-content mt-1">{t('health.hot')}</p>}
      </div>

      {/* Memory & Disk — the section appears only with a reading; a missing
          memory field in the response used to crash the whole device tab. */}
      {(mem || disk) && (
      <div>
        <h3 className="text-sm font-semibold text-content mb-2">{t('control.sectionMemory')}</h3>
        <div className="grid grid-cols-2 gap-3">
          {mem && (
          <div className="bg-surface-raised rounded-lg p-3">
            <div className="flex justify-between text-xs mb-1">
              <span className="text-content-muted">{t('control.ram')}</span>
              <span className="font-medium">{mem.usedPercent}%</span>
            </div>
            {/* The track was invisible in the card token (same color) — `bg-surface`
                gives contrast on `bg-surface-raised`. */}
            <div className="h-2 bg-surface rounded-full overflow-hidden">
              <div className="h-full bg-brand-navy rounded-full" style={{ width: `${mem.usedPercent}%` }} />
            </div>
            <div className="text-[10px] text-content-faint mt-1">
              {Math.round(mem.usedKb / 1024)}MB / {Math.round(mem.totalKb / 1024)}MB
            </div>
          </div>
          )}
          {disk && (
          <div className="bg-surface-raised rounded-lg p-3">
            <div className="flex justify-between text-xs mb-1">
              <span className="text-content-muted">{t('control.storage')}</span>
              <span className={`font-medium ${diskFull ? 'text-danger-content' : ''}`}>{disk.usedPercent}%</span>
            </div>
            <div className="h-2 bg-surface rounded-full overflow-hidden">
              <div className={`h-full rounded-full ${diskFull ? 'bg-danger-content' : 'bg-info-content'}`} style={{ width: `${disk.usedPercent}%` }} />
            </div>
            <div className="text-[10px] text-content-faint mt-1">
              {Math.round(disk.usedKb / 1024)}MB / {Math.round(disk.totalKb / 1024)}MB
            </div>
            {diskFull && <p className="text-[11px] text-warn-content mt-1 leading-snug">{t('health.diskFull')}</p>}
          </div>
          )}
        </div>
      </div>
      )}

      {/* Thermal */}
      {info.thermal?.cpuTemp != null && (
        <div>
          <h3 className="text-sm font-semibold text-content mb-2">{t('control.cpuTemp')}</h3>
          <div className="bg-surface-raised rounded-lg p-3 inline-block">
            <span className="text-lg font-bold text-content">{info.thermal?.cpuTemp?.toFixed(1)}°C</span>
          </div>
        </div>
      )}

      {/* Network & Connectivity */}
      <div>
        <h3 className="text-sm font-semibold text-content mb-2">{t('control.sectionNetwork')}</h3>
        <div className="space-y-2">
          {/* SIM — the first question in SMS/OTP login tests: which card/carrier
              is in the phone. Data from the device row. */}
          <div className="text-xs">
            <span className="text-content-muted">{t('control.sim')}:</span>{' '}
            {cards.length > 0 ? (
              <span className="font-medium text-content">
                {cards.map((s: any) => `${s.operator || s.type}`).join(', ')}
              </span>
            ) : (
              <span className="text-content-faint">{t('control.simNoCard')}</span>
            )}
          </div>
          {/* SSID — which Wi-Fi network the phone is on (app backend access can
              depend on the network). */}
          {info.network?.ssid && (
            <div className="text-xs">
              <span className="text-content-muted">Wi‑Fi:</span>{' '}
              <span className="font-medium text-content">{info.network.ssid}</span>
            </div>
          )}
          {info.network?.ip && (
            <div className="text-xs flex items-center gap-1.5">
              <span className="text-content-muted">IP:</span>
              <button
                type="button"
                title={t('control.copyIp')}
                onClick={() => {
                  try {
                    navigator.clipboard?.writeText(info.network.ip);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  } catch { /* clipboard blocked outside https — oh well */ }
                }}
                className="font-mono bg-surface-raised hover:bg-surface px-1.5 py-0.5 rounded transition-colors"
              >
                {info.network.ip}
              </button>
              {copied && <span className="text-ok-content">{t('control.copied')}</span>}
            </div>
          )}
          <div className="flex items-center gap-3 flex-wrap">
            <button onClick={toggleWifi} disabled={toggling === 'wifi'}
              className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-medium transition-colors disabled:opacity-50 ${
                info.network?.wifi ? 'bg-ok-surface text-ok-content hover:bg-ok-border' : 'bg-surface-raised text-content-muted hover:bg-surface'
              }`}>
              Wi-Fi {info.network?.wifi ? t('control.on') : t('control.off')}
            </button>
            <button onClick={toggleBluetooth} disabled={toggling === 'bt'}
              className={`flex items-center gap-2 px-3 py-1.5 rounded text-xs font-medium transition-colors disabled:opacity-50 ${
                info.network?.bluetooth ? 'bg-info-surface text-info-content hover:bg-info-border' : 'bg-surface-raised text-content-muted hover:bg-surface'
              }`}>
              Bluetooth {info.network?.bluetooth ? t('control.on') : t('control.off')}
            </button>
            <button onClick={loadInfo} className="px-3 py-1.5 bg-surface-raised hover:bg-surface text-content-muted rounded text-xs font-medium transition-colors">
              {t('control.refresh')}
            </button>
            {refreshedAt && (
              <span className="text-[11px] text-content-faint">
                {t('control.updatedAt', { time: refreshedAt.toLocaleTimeString() })}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function FilesTab({ serial }: { serial: string }) {
  const t = useT();
  const [currentPath, setCurrentPath] = useState('/sdcard');
  const [files, setFiles] = useState<any[]>([]);
  /** File awaiting delete confirmation (null = dialog closed). */
  const [fileToRemove, setFileToRemove] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { loadFiles(currentPath); }, [currentPath]);

  async function loadFiles(dirPath: string) {
    setLoading(true);
    try {
      const data = await deviceApi.listFiles(serial, dirPath);
      setFiles(data.files);
    } catch { setFiles([]); }
    finally { setLoading(false); }
  }

  function navigate(name: string) {
    setCurrentPath(currentPath === '/' ? `/${name}` : `${currentPath}/${name}`);
  }

  function goUp() {
    const parent = currentPath.split('/').slice(0, -1).join('/') || '/';
    setCurrentPath(parent);
  }

  async function downloadFile(name: string) {
    // `<a href>` didn't carry the token (the access token lives in memory and is
    // sent as a Bearer; only the refresh token is a cookie), so the pull route
    // bounced 401 — "file unavailable on the site". So we fetch with a header,
    // like on upload, and save from the blob.
    const filePath = `${currentPath}/${name}`;
    try {
      const { getToken } = await import('../lib/api.js');
      const token = getToken();
      const res = await fetch(deviceApi.pullFile(serial, filePath), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error('pull failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      notifyError(t('files.downloadFailed'), err);
    }
  }

  function deleteFile(name: string) {
    setFileToRemove(name);
  }
  async function doDeleteFile() {
    const name = fileToRemove;
    if (!name) return;
    setFileToRemove(null);
    try {
      await deviceApi.deleteFile(serial, `${currentPath}/${name}`);
      await loadFiles(currentPath);
    } catch (err) { notifyError(t('files.deleteFailed'), err); }
  }

  async function uploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const { getToken } = await import('../lib/api.js');
      const token = getToken();
      await fetch(`/api/v1/devices/${serial}/files/push?path=${encodeURIComponent(currentPath)}`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      await loadFiles(currentPath);
    } catch (err) { notifyError(t('files.uploadFailed'), err); }
    finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function formatSize(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  /** Emoji by type — a quick cue without loading icons or dependencies. */
  function fileIcon(f: { isDirectory: boolean; name: string }): string {
    if (f.isDirectory) return '📁';
    const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp', 'svg'].includes(ext)) return '🖼️';
    if (['mp4', 'mkv', 'mov', 'webm', 'avi', '3gp'].includes(ext)) return '🎬';
    if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext)) return '🎵';
    if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return '🗜️';
    if (ext === 'apk') return '📦';
    if (ext === 'pdf') return '📕';
    if (['doc', 'docx'].includes(ext)) return '📝';
    if (['xls', 'xlsx', 'csv'].includes(ext)) return '📊';
    if (['txt', 'log', 'json', 'xml', 'md', 'yml', 'yaml'].includes(ext)) return '📃';
    return '📄';
  }

  // Folders first, then alphabetical and natural order (file2 before file10).
  const sorted = [...files].sort((a: any, b: any) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return (
    <div className="space-y-3">
      <ConfirmDialog
        open={fileToRemove != null}
        title={t('files.deleteTitle')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doDeleteFile}
        onCancel={() => setFileToRemove(null)}
      >
        <p className="break-all">{t('files.deletePrefix')} <span className="font-mono text-content">{fileToRemove}</span>?</p>
      </ConfirmDialog>
      {/* Path bar */}
      <div className="flex items-center gap-2">
        <button onClick={goUp} disabled={currentPath === '/'} className="px-2 py-1 bg-surface-raised hover:bg-surface-raised rounded text-xs disabled:opacity-50">
          ..
        </button>
        {/* Breadcrumb — each path segment is clickable to jump up without
            repeated "..". */}
        <div className="flex-1 flex items-center gap-1 text-xs font-mono bg-surface-raised px-2 py-1 rounded overflow-x-auto whitespace-nowrap">
          <button onClick={() => setCurrentPath('/')} className="hover:underline text-info-content">/</button>
          {(currentPath === '/' ? [] : currentPath.split('/').filter(Boolean)).map((seg, i, arr) => {
            const path = '/' + arr.slice(0, i + 1).join('/');
            const last = i === arr.length - 1;
            return (
              <span key={path} className="flex items-center gap-1">
                <span className="text-content-faint">/</span>
                <button
                  onClick={() => setCurrentPath(path)}
                  className={last ? 'text-content font-medium' : 'text-info-content hover:underline'}
                >
                  {seg}
                </button>
              </span>
            );
          })}
        </div>
        <button onClick={() => fileInputRef.current?.click()} disabled={uploading}
          className="px-3 py-1 bg-brand-navy text-white rounded text-xs font-medium disabled:opacity-50">
          {uploading ? t('files.uploading') : t('files.upload')}
        </button>
        <input ref={fileInputRef} type="file" className="hidden" onChange={uploadFile} />
        <button onClick={() => loadFiles(currentPath)} className="px-2 py-1 bg-surface-raised hover:bg-surface-raised rounded text-xs">
          {t('files.refresh')}
        </button>
      </div>

      {/* File list */}
      {loading ? (
        <p className="text-sm text-content-muted">{t('common.loading')}</p>
      ) : files.length === 0 ? (
        <p className="text-sm text-content-muted">{t('files.empty')}</p>
      ) : (
        <div className="border border-border-subtle rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-surface-raised text-content-muted uppercase text-[10px]">
              <tr>
                <th className="text-left px-3 py-1.5">{t('files.colName')}</th>
                <th className="text-right px-3 py-1.5 w-20 whitespace-nowrap">{t('files.colSize')}</th>
                <th className="text-right px-3 py-1.5 whitespace-nowrap">{t('files.colActions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {sorted.map((f: any) => (
                <tr key={f.name} className="hover:bg-surface-raised">
                  <td className="px-3 py-1.5">
                    <span className="flex items-center gap-2">
                      <span className="shrink-0" aria-hidden="true">{fileIcon(f)}</span>
                      {f.isDirectory ? (
                        <button onClick={() => navigate(f.name)} className="text-info-content hover:underline font-medium text-left break-all">
                          {f.name}
                        </button>
                      ) : (
                        <span className="text-content break-all">{f.name}</span>
                      )}
                    </span>
                  </td>
                  <td className="text-right px-3 py-1.5 text-content-faint font-mono whitespace-nowrap">
                    {f.isDirectory ? '—' : formatSize(f.size)}
                  </td>
                  <td className="text-right px-3 py-1.5 space-x-3 whitespace-nowrap">
                    {!f.isDirectory && (
                      <button onClick={() => downloadFile(f.name)} className="text-accent-content hover:underline">{t('files.download')}</button>
                    )}
                    <button onClick={() => deleteFile(f.name)} className="text-danger-content hover:text-danger-content">{t('common.delete')}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function DebugTab({ serial }: { serial: string }) {
  const t = useT();
  const [status, setStatus] = useState<{
    enabled: boolean;
    host?: string;
    port?: number;
    connectCommand?: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyBlocked, setCopyBlocked] = useState(false);

  // Port forwarding state
  const [forwards, setForwards] = useState<Array<{ serial: string; local: string; remote: string }>>([]);
  const [reverses, setReverses] = useState<Array<{ remote: string; local: string }>>([]);
  const [fwdLocal, setFwdLocal] = useState('tcp:');
  const [fwdRemote, setFwdRemote] = useState('tcp:');
  const [revRemote, setRevRemote] = useState('tcp:');
  const [revLocal, setRevLocal] = useState('tcp:');
  const [fwdBusy, setFwdBusy] = useState(false);

  useEffect(() => {
    loadStatus();
    loadForwards();
  }, []);

  async function loadStatus() {
    try {
      const data = await deviceApi.getRemoteDebugStatus(serial);
      setStatus(data);
    } catch {
      setStatus({ enabled: false });
    } finally {
      setLoading(false);
    }
  }

  async function toggle() {
    setToggling(true);
    try {
      if (status?.enabled) {
        await deviceApi.disableRemoteDebug(serial);
      } else {
        await deviceApi.enableRemoteDebug(serial);
      }
      await loadStatus();
    } catch (err: any) {
      console.error('Remote debug toggle failed:', err);
    } finally {
      setToggling(false);
    }
  }

  function copyCommand() {
    if (!status?.connectCommand) return;

    /*
      The clipboard, like WebCodecs, only works in a secure context. Over plain
      `http://host:port`, `navigator.clipboard` doesn't exist, so the button
      threw and looked broken from the outside. The command is on screen anyway,
      so we just tell the user to select it manually.
    */
    if (!navigator.clipboard) {
      setCopyBlocked(true);
      return;
    }

    void navigator.clipboard
      .writeText(status.connectCommand)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setCopyBlocked(true));
  }

  async function loadForwards() {
    try {
      const [fwd, rev] = await Promise.all([
        deviceApi.listForwards(serial),
        deviceApi.listReverses(serial),
      ]);
      setForwards(fwd.forwards ?? []);
      setReverses(rev.reverses ?? []);
    } catch {}
  }

  async function addForward(e: React.FormEvent) {
    e.preventDefault();
    if (!fwdLocal || !fwdRemote) return;
    setFwdBusy(true);
    try {
      await deviceApi.createForward(serial, fwdLocal, fwdRemote);
      setFwdLocal('tcp:');
      setFwdRemote('tcp:');
      await loadForwards();
    } catch (err) { notifyError(t('debug.forwardAddFailed'), err); }
    finally { setFwdBusy(false); }
  }

  async function removeForward(local: string) {
    try {
      await deviceApi.removeForward(serial, local);
      await loadForwards();
    } catch (err) { notifyError(t('debug.forwardRemoveFailed'), err); }
  }

  async function addReverse(e: React.FormEvent) {
    e.preventDefault();
    if (!revRemote || !revLocal) return;
    setFwdBusy(true);
    try {
      await deviceApi.createReverse(serial, revRemote, revLocal);
      setRevRemote('tcp:');
      setRevLocal('tcp:');
      await loadForwards();
    } catch (err) { notifyError(t('debug.reverseAddFailed'), err); }
    finally { setFwdBusy(false); }
  }

  async function removeReverse(remote: string) {
    try {
      await deviceApi.removeReverse(serial, remote);
      await loadForwards();
    } catch (err) { notifyError(t('debug.reverseRemoveFailed'), err); }
  }

  if (loading) {
    return <p className="text-sm text-content-muted">{t('common.loading')}</p>;
  }

  return (
    <div className="space-y-6">
      {/* Remote ADB */}
      <div>
        <h3 className="text-sm font-semibold text-content mb-2">{t('debug.title')}</h3>
        <p className="text-xs text-content-muted mb-3">
          {t('debug.hint')}
        </p>

        <button
          onClick={toggle}
          disabled={toggling}
          className={`px-4 py-1.5 rounded text-sm font-medium transition-colors disabled:opacity-50 ${
            status?.enabled
              ? 'bg-term-bg hover:bg-term-raised text-term-text'
              : 'bg-brand-navy hover:bg-brand-navy-light text-white'
          }`}
        >
          {toggling ? t('debug.working') : status?.enabled ? t('debug.disable') : t('debug.enable')}
        </button>

        {status?.enabled && status.connectCommand && (
          <div className="bg-term-bg rounded-lg p-3 mt-3">
            <div className="flex items-center justify-between gap-2">
              <code className="text-term-ok text-sm font-mono flex-1 select-all">
                {status.connectCommand}
              </code>
              <button
                onClick={copyCommand}
                className="text-xs bg-term-raised hover:bg-term-muted/40 text-term-text px-2 py-1 rounded transition-colors flex-shrink-0"
              >
                {copied ? t('debug.copied') : t('debug.copy')}
              </button>
              {copyBlocked && (
                <span className="text-xs text-warn-content">
                  {t('control.copyManually')}
                </span>
              )}
            </div>
            <p className="text-xs text-content-muted mt-2">
              {t('debug.inspectBefore')} <code className="text-content-faint">chrome://inspect</code> {t('debug.inspectAfter')}
            </p>
          </div>
        )}
      </div>

      <hr className="border-border-subtle" />

      {/* Port Forward: PC → Device */}
      <div>
        <h3 className="text-sm font-semibold text-content mb-1">{t('debug.forwardTitle')} <span className="font-normal text-content-faint">{t('debug.forwardDir')}</span></h3>
        <p className="text-xs text-content-muted mb-3">{t('debug.forwardHint')}</p>

        <form onSubmit={addForward} className="flex gap-2 items-center mb-2">
          <input
            type="text" value={fwdLocal} onChange={(e) => setFwdLocal(e.target.value)}
            placeholder="tcp:8080" className="w-28 px-2 py-1 border border-border-strong rounded text-xs font-mono focus:outline-none focus:ring-1 focus:ring-brand-red"
          />
          <span className="text-content-faint text-xs">→</span>
          <input
            type="text" value={fwdRemote} onChange={(e) => setFwdRemote(e.target.value)}
            placeholder="tcp:8080" className="w-28 px-2 py-1 border border-border-strong rounded text-xs font-mono focus:outline-none focus:ring-1 focus:ring-brand-red"
          />
          <button type="submit" disabled={fwdBusy}
            className="bg-brand-navy text-white px-3 py-1 rounded text-xs font-medium disabled:opacity-50">
            {t('common.add')}
          </button>
        </form>

        {forwards.length > 0 && (
          <div className="space-y-1">
            {forwards.map((f, i) => (
              <div key={i} className="flex items-center gap-2 text-xs bg-surface-raised rounded px-2 py-1">
                <code className="font-mono text-content">{f.local}</code>
                <span className="text-content-faint">→</span>
                <code className="font-mono text-content">{f.remote}</code>
                <button onClick={() => removeForward(f.local)}
                  className="ml-auto text-danger-content hover:text-danger-content text-xs">{t('common.remove')}</button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Reverse Forward: Device → PC */}
      <div>
        <h3 className="text-sm font-semibold text-content mb-1">{t('debug.reverseTitle')} <span className="font-normal text-content-faint">{t('debug.reverseDir')}</span></h3>
        <p className="text-xs text-content-muted mb-3">{t('debug.reverseHint')}</p>

        <form onSubmit={addReverse} className="flex gap-2 items-center mb-2">
          <input
            type="text" value={revRemote} onChange={(e) => setRevRemote(e.target.value)}
            placeholder="tcp:3000" className="w-28 px-2 py-1 border border-border-strong rounded text-xs font-mono focus:outline-none focus:ring-1 focus:ring-brand-red"
          />
          <span className="text-content-faint text-xs">→</span>
          <input
            type="text" value={revLocal} onChange={(e) => setRevLocal(e.target.value)}
            placeholder="tcp:3000" className="w-28 px-2 py-1 border border-border-strong rounded text-xs font-mono focus:outline-none focus:ring-1 focus:ring-brand-red"
          />
          <button type="submit" disabled={fwdBusy}
            className="bg-brand-navy text-white px-3 py-1 rounded text-xs font-medium disabled:opacity-50">
            {t('common.add')}
          </button>
        </form>

        {reverses.length > 0 && (
          <div className="space-y-1">
            {reverses.map((r, i) => (
              <div key={i} className="flex items-center gap-2 text-xs bg-surface-raised rounded px-2 py-1">
                <code className="font-mono text-content">device:{r.remote}</code>
                <span className="text-content-faint">→</span>
                <code className="font-mono text-content">{r.local}</code>
                <button onClick={() => removeReverse(r.remote)}
                  className="ml-auto text-danger-content hover:text-danger-content text-xs">{t('common.remove')}</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
