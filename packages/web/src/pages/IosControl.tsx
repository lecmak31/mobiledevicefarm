import { normalizeOpenUrl } from '@mdf/shared';
import { notifyError } from '../lib/notices.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, KeyboardEvent as ReactKeyboardEvent, FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { ApiError, deviceApi, iosApi, feedbackApi } from '../lib/api.js';
import { markSessionExpired } from '../lib/session-expired.js';
import { useT } from '../lib/i18n/index.js';
import { useSettingsOptional } from '../lib/settings-context.js';
import { useNavGuard } from '../lib/nav-guard.js';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';
import IosAccessibility from '../components/device/IosAccessibility.js';
import { IosVideoView, webCodecsAvailable } from '../components/device/IosVideoView.js';
import { withPageHost } from '../lib/stream-host.js';
import { iosKeyName } from '../lib/ios-keys.js';
import { useAxNav } from '../components/device/useAxNav.js';

/**
 * iOS device control — a separate page, deliberately kept apart from the Android
 * `DeviceControl` (different protocol: MJPEG + thin WDA channel) but with the same
 * LAYOUT: phone on the left at full height, header, tabs and tool panel on the
 * right. This way the operator doesn't learn a second screen.
 *
 * The tabs are platform-aware: iOS has only what has an equivalent — Tools
 * (hardware buttons, rotate, screenshot) and Inspector (XCUITest tree). Android-only
 * (Shell, Files, ADB, Logcat) deliberately doesn't exist.
 */

type Tab = 'tools' | 'inspector' | 'info' | 'apps' | 'logs' | 'accessibility';

function gb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

function formatSec(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

interface WdaNode {
  type?: string;
  name?: string;
  label?: string;
  value?: string;
  rect?: { x: number; y: number; width: number; height: number };
  isEnabled?: string | boolean;
  isVisible?: string | boolean;
  children?: WdaNode[];
}

/** Short node label: type without the XCUIElementType prefix + description. */
function nodeLabel(w: WdaNode): string {
  const kind = (w.type ?? '').replace('XCUIElementType', '') || '?';
  const description = w.label || w.name || w.value || '';
  return description ? `${kind} · ${description}` : kind;
}

function Branch({ w, depth, selected, onSelect }: {
  w: WdaNode; depth: number; selected: WdaNode | null; onSelect: (w: WdaNode) => void;
}) {
  const [open, setOpen] = useState(depth < 2);
  const children = w.children ?? [];
  return (
    <div>
      <div
        className={`flex items-center gap-1 rounded px-1 py-0.5 text-xs cursor-pointer ${
          selected === w ? 'bg-accent-surface text-accent-content' : 'text-content hover:bg-surface-raised'
        }`}
        style={{ paddingLeft: depth * 12 + 4 }}
        onClick={() => onSelect(w)}
      >
        {children.length > 0 ? (
          <button
            onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
            className="w-3 shrink-0 text-content-muted"
          >
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="w-3 shrink-0" />
        )}
        <span className="truncate">{nodeLabel(w)}</span>
      </div>
      {open && children.map((d, i) => (
        <Branch key={i} w={d} depth={depth + 1} selected={selected} onSelect={onSelect} />
      ))}
    </div>
  );
}

function Attribute({ k, v }: { k: string; v: unknown }) {
  if (v === undefined || v === null || v === '') return null;
  return (
    <div className="flex gap-2 text-xs">
      <span className="w-16 shrink-0 text-content-muted">{k}</span>
      <span className="break-all text-content">{String(v)}</span>
    </div>
  );
}

/** "Label — value" row in the Device tab; skips empty ones. */
function Row({ k, v }: { k: string; v: unknown }) {
  if (v === undefined || v === null || v === '') return null;
  return (
    <div className="flex justify-between gap-3 py-0.5 text-sm">
      <span className="text-content-muted">{k}</span>
      <span className="break-all text-right text-content">{String(v)}</span>
    </div>
  );
}

/** Apps tab: list, filter, launch, uninstall, .ipa install. */
function AppsTab({ serial }: { serial: string }) {
  const t = useT();
  const [apps, setApps] = useState<{ bundle: string; name: string; version: string | null }[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [action, setAction] = useState(''); // bundle currently being acted on
  const [installing, setInstalling] = useState(false);
  const [toRemove, setToRemove] = useState<{ bundle: string; name: string } | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function refresh() {
    setLoading(true);
    try {
      setApps((await iosApi.apps(serial)).apps ?? []);
    } catch {
      setApps([]);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, []);

  async function install(file: File) {
    if (!file.name.toLowerCase().endsWith('.ipa')) { setInstallError(t('ios.ipaOnly')); return; }
    setInstalling(true);
    try { await iosApi.installIpa(serial, file); await refresh(); }
    catch { setInstallError(t('ios.installFailed')); }
    finally { setInstalling(false); }
  }
  async function launch(bundle: string) {
    setAction(bundle);
    try { await iosApi.launchApp(serial, bundle); } catch { /* silent */ } finally { setAction(''); }
  }
  async function doUninstall() {
    const b = toRemove?.bundle;
    if (!b) return;
    setToRemove(null);
    setAction(b);
    try { await iosApi.uninstallApp(serial, b); setApps((a) => a.filter((x) => x.bundle !== b)); }
    catch { /* silent */ } finally { setAction(''); }
  }

  const filtered = apps.filter((a) => !filter || `${a.name} ${a.bundle}`.toLowerCase().includes(filter.toLowerCase()));
  const key = 'px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm';

  return (
    <div className="flex flex-col h-full">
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
        open={toRemove != null}
        title={t('apps.uninstall')}
        confirmLabel={t('apps.uninstall')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doUninstall}
        onCancel={() => setToRemove(null)}
      >
        <p>{t('apps.confirmUninstall')}</p>
        {toRemove && <p className="mt-1 break-all font-mono text-xs text-content">{toRemove.bundle}</p>}
      </ConfirmDialog>

      <div className="mb-3 flex flex-shrink-0 items-center gap-2">
        <input
          type="search" value={filter} onChange={(e) => setFilter(e.target.value)}
          placeholder={t('apps.filter')}
          className="flex-1 rounded-lg border border-border-strong px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-red"
        />
        <input
          ref={fileRef} type="file" accept=".ipa" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void install(f); e.target.value = ''; }}
        />
        <button onClick={() => fileRef.current?.click()} disabled={installing} className={key}>
          {installing ? t('apps.installing') : t('ios.installIpa')}
        </button>
        <button
          onClick={() => void refresh()} disabled={loading}
          className="rounded-lg bg-brand-navy px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          {loading ? '…' : t('ios.infoRefresh')}
        </button>
        <span className="text-xs text-content-faint">{t('ios.appsCount', { count: filtered.length })}</span>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
        {filtered.map((a) => (
          <div key={a.bundle} className="flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-surface-raised">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm text-content">{a.name}</span>
              <span className="truncate font-mono text-xs text-content-faint">{a.bundle}</span>
              {a.version && <span className="shrink-0 text-[11px] text-content-faint">v{a.version}</span>}
            </span>
            <div className="flex shrink-0 gap-1">
              <button
                onClick={() => void launch(a.bundle)} disabled={action === a.bundle}
                className="rounded bg-ok-surface px-2 py-0.5 text-xs font-medium text-ok-content hover:bg-ok-border disabled:opacity-50"
              >
                {t('apps.launch')}
              </button>
              <button
                onClick={() => setToRemove({ bundle: a.bundle, name: a.name })} disabled={action === a.bundle}
                className="rounded bg-danger-surface px-2 py-0.5 text-xs font-medium text-danger-content hover:bg-danger-border disabled:opacity-50"
              >
                {t('apps.uninstall')}
              </button>
            </div>
          </div>
        ))}
        {!loading && filtered.length === 0 && (
          <p className="py-4 text-center text-sm text-content-faint">{t('apps.none')}</p>
        )}
      </div>
    </div>
  );
}

/**
 * Logs tab: live syslog tail. iOS has no history buffer (go-ios syslog only
 * streams), so you see from the moment you press Start. The provider keeps one
 * syslog per phone; we poll for new lines after the sequence every 1s.
 */
function LogsTab({ serial }: { serial: string }) {
  const t = useT();
  const [lines, setLinie] = useState<string[]>([]);
  const [active, setActive] = useState(false);
  const seqRef = useRef(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    let stop = false;
    const tick = async () => {
      try {
        const d = await iosApi.syslogTail(serial, seqRef.current);
        if (stop) return;
        if (d.seq) seqRef.current = d.seq;
        if (d.lines?.length) setLinie((prev) => [...prev, ...d.lines].slice(-2000));
      } catch { /* transient error — we retry on the next tick */ }
    };
    void tick();
    const h = setInterval(() => void tick(), 1000);
    return () => { stop = true; clearInterval(h); };
  }, [active, serial]);

  // Auto-scroll to the bottom on new lines (the log runs down like a console).
  useEffect(() => {
    const b = boxRef.current;
    if (b) b.scrollTop = b.scrollHeight;
  }, [lines]);

  return (
    <div className="flex flex-col h-full">
      <div className="mb-2 flex flex-shrink-0 items-center gap-3">
        <button
          onClick={() => setActive((a) => !a)}
          className={`rounded-lg px-3 py-1.5 text-xs font-medium text-white ${active ? 'bg-brand-red hover:bg-brand-red-dark' : 'bg-brand-navy'}`}
        >
          {active ? `■ ${t('ios.logsStop')}` : `▶ ${t('ios.logsStart')}`}
        </button>
        {active && (
          <span className="flex items-center gap-1 text-xs text-content-muted">
            <span className="h-2 w-2 animate-pulse rounded-full bg-brand-red" />
            {t('ios.logsLive')}
          </span>
        )}
        {lines.length > 0 && (
          <button onClick={() => setLinie([])} className="text-xs text-content-muted hover:text-content">
            {t('ios.logsClear')}
          </button>
        )}
        <span className="ml-auto text-xs text-content-faint">{t('ios.logsHint')}</span>
      </div>
      <div ref={boxRef} className="min-h-0 flex-1 overflow-y-auto rounded-lg bg-term-bg p-3 font-mono text-[10px] leading-4 text-term-muted">
        {lines.length > 0 ? (
          lines.map((l, i) => <div key={i} className="whitespace-pre-wrap break-all">{l}</div>)
        ) : (
          <p>{active ? t('common.loading') : t('ios.logsEmpty')}</p>
        )}
      </div>
    </div>
  );
}

export default function IosControl() {
  const { serial } = useParams<{ serial: string }>();
  const navigate = useNavigate();
  const t = useT();
  const settingsCtx = useSettingsOptional();
  const { register } = useNavGuard();

  const [device, setDevice] = useState<any>(null);
  const [error, setError] = useState('');
  const [takeoverAttempt, setTakeoverAttempt] = useState(0);
  const [retryableError, setRetryableError] = useState(false);
  const [providerHint, setProviderHint] = useState(false); // show "no iOS provider / set WDA_TEAM" guidance
  const [note, setNote] = useState('');
  const [tab, setTab] = useState<Tab>('tools');
  const [horizontal, setHorizontal] = useState(false); // orientation from the real MJPEG frame (landscape?)
  const imgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Default "Open URL" address from farm settings (apps.openUrlDefault); empty = empty field.
  const [urlAddress, setUrlAddress] = useState(String(settingsCtx?.settings['apps.openUrlDefault'] ?? ''));
  // On a direct page load the settings arrive after the first render — follow the
  // default when it arrives or changes, unless the operator already typed something.
  const defaultUrl = String(settingsCtx?.settings['apps.openUrlDefault'] ?? '');
  const lastDefaultUrl = useRef(defaultUrl);
  useEffect(() => {
    // Read the previous default now: the updater runs later, after the ref moved on.
    const previous = lastDefaultUrl.current;
    lastDefaultUrl.current = defaultUrl;
    setUrlAddress((current) => (current === previous ? defaultUrl : current));
  }, [defaultUrl]);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [previewFocus, setPreviewFocus] = useState(false); // whether the keyboard goes to the phone
  const [streamNonce, setStreamNonce] = useState(0); // forces a fresh MJPEG connection
  const [streamSrc, setStreamSrc] = useState(''); // MJPEG URL with a ticket (empty = no preview)
  // Fast preview: the phone's own H.264 over WS (provider-ios video.ts). Preferred
  // when the provider captures; on any failure we fall back to MJPEG.
  const [videoSrc, setVideoSrc] = useState('');
  const [videoFailed, setVideoFailed] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingLoading, setRecordingLoading] = useState(false);
  const [tree, setTree] = useState<WdaNode | null>(null);
  const [selected, setSelected] = useState<WdaNode | null>(null);
  const [loadingTree, setLoadingTree] = useState(false);
  const [info, setInfo] = useState<any>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [infoError, setInfoError] = useState('');
  const readInfoRef = useRef<AbortController | null>(null);
  useEffect(() => {
    setInfo(null);
    setInfoError('');
    setLoadingInfo(false);
    return () => { readInfoRef.current?.abort(); readInfoRef.current = null; };
  }, [serial]);
  const [exitTo, setExitTo] = useState<string | null>(null); // target of the exit modal
  const [sessionRating, setSessionRating] = useState<number | null>(null);
  const [highlightedRating, setHighlightedRating] = useState<number | null>(null);
  const [sessionComment, setSessionComment] = useState('');
  const [sessionActive, setSessionActive] = useState(false);
  const [termin, setTermin] = useState<number | null>(null); // epoch ms of idle expiry
  const [remaining, setRemaining] = useState<number | null>(null); // seconds until expiry
  const [nextBooking, setNextBooking] = useState<{ startsAt: string; by: string } | null>(null);
  const [sessionTakenOver, setSessionTakenOver] = useState(false); // someone took over the phone

  const startRef = useRef<{ x: number; y: number } | null>(null);
  const holdRef = useRef<number | null>(null); // long-press timer
  const longPressRef = useRef(false); // whether the press already fired (onUp should skip tap/swipe)
  const holdingRef = useRef(false); // guard active only while we hold the phone
  const timeoutMinRef = useRef(30); // idle limit (min); the server overrides it
  const mySessionRef = useRef<string | null>(null); // our session id (to detect a takeover)
  const keyQueue = useRef<Promise<unknown>>(Promise.resolve()); // serialize key sending
  const ax = useAxNav(serial, sessionActive && !sessionTakenOver);

  const ownershipRef = useRef<{ serial: string; id: string | null; pending?: Promise<unknown>; cancelled: boolean } | null>(null);

  function takeoverError(err: unknown) {
    const status = err instanceof ApiError ? err.status : 0;
    const code = err instanceof ApiError ? err.body?.code : undefined;
    const key = status === 409 && code === 'in_use' ? 'control.inUse'
      : status === 401 ? 'ios.authExpired'
      : status === 404 ? 'control.notFound'
      : status === 403 ? 'ios.accessDenied'
      : status === 502 || status === 503 || status === 504 || status === 0 ? 'ios.providerUnavailable'
      : 'ios.sessionFailed';
    setError(t(key));
    setRetryableError(status !== 401 && status !== 403 && status !== 404);
    // 404 (device not registered by any iOS provider) or an unreachable provider:
    // tell the operator the provider likely isn't running, instead of a bare error.
    setProviderHint(status === 404 || status === 502 || status === 503 || status === 504 || status === 0);
  }

  useEffect(() => {
    if (!serial) return;
    let cancelled = false;
    const ownership: NonNullable<typeof ownershipRef.current> = { serial, id: null, cancelled: false };
    ownershipRef.current = ownership;
    holdingRef.current = false;
    mySessionRef.current = null;
    setSessionActive(false);
    setError('');
    let pending: Promise<void> | undefined;
    // StrictMode unmounts and mounts the effect in the same tick. Deferring the
    // start prevents an already-stale effect from acquiring the phone.
    const start = setTimeout(() => {
      pending = (async () => {
        try {
          const d = await deviceApi.get(serial);
          if (cancelled) return;
          setDevice(d.device);
          const acquired = await iosApi.acquire(serial);
          ownership.id = acquired.sessionId ?? null;
          if (cancelled) return;
          mySessionRef.current = ownership.id;
          setNextBooking(acquired.nextBooking ?? null);
          holdingRef.current = true;
          setSessionActive(true);
        } catch (err) { if (!cancelled) takeoverError(err); }
      })();
      ownership.pending = pending;
    }, 0);
    return () => {
      cancelled = true;
      ownership.cancelled = true;
      clearTimeout(start);
      // We also wait for a late acquire: leaving mid-request must not leave an
      // active session without a screen to release it.
      setTimeout(() => {
        void (async () => {
          await ownership.pending?.catch(() => undefined);
          if (ownership.id) await iosApi.release(serial, ownership.id).catch(() => {});
        })();
      }, 200);
    };
  }, [serial, takeoverAttempt]);

  // Nav guard: while we hold the phone, a click in the menu bar (or "Release"/
  // "Back") shows a modal — like Android. Without holding we let it through.
  useEffect(() => {
    register((to) => {
      if (!holdingRef.current) return false;
      setExitTo(to);
      return true;
    });
    return () => register(null);
  }, [register]);

  // MJPEG in an <img> doesn't resume after a drop — we force a fresh connection
  // when the tab comes back to the front (browsers often kill background streams).
  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === 'visible') setStreamNonce((n) => n + 1); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // MJPEG source with a one-time ticket — the iOS preview is only for the session
  // holder (the server issues a ticket to the owner alone). A fresh ticket on every
  // (re)connect: `streamNonce` bumps on onError, resume, and the tab returning to
  // front. 403 = we no longer hold the phone → don't retry.
  useEffect(() => {
    const base = device?.streamUrl as string | undefined;
    if (!serial || !sessionActive || sessionTakenOver || !base) { setStreamSrc(''); setVideoSrc(''); return; }
    let cancelled = false;
    void (async () => {
      try {
        const { ticket, videoStreamUrl } = await deviceApi.streamTicket(serial);
        if (cancelled) return;
        if (videoStreamUrl && !videoFailed && webCodecsAvailable()) {
          setStreamSrc('');
          setVideoSrc(`${withPageHost(videoStreamUrl)}?ticket=${encodeURIComponent(ticket)}&r=${streamNonce}`);
          return;
        }
        setVideoSrc('');
        setStreamSrc(`${base}${base.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(ticket)}&r=${streamNonce}`);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 403) { holdingRef.current = false; setSessionTakenOver(true); }
        setStreamSrc('');
        setVideoSrc('');
      }
    })();
    return () => { cancelled = true; };
  }, [serial, sessionActive, sessionTakenOver, streamNonce, device?.streamUrl, videoFailed]);

  // Orientation from the real MJPEG frame. onLoad can fire only once for multipart,
  // so we add a periodic read of the natural dimensions — it catches rotation
  // (including app-forced, not just the Rotate button).
  useEffect(() => {
    const h = setInterval(() => {
      const el = imgRef.current;
      if (el && el.naturalWidth && el.naturalHeight) {
        const now = el.naturalWidth > el.naturalHeight;
        setHorizontal((prev) => (prev === now ? prev : now));
      }
    }, 1200);
    return () => clearInterval(h);
  }, []);

  // Session timer: every 15s we read session activity from the server (bumped on
  // every action), and from it compute the idle auto-release deadline.
  useEffect(() => {
    if (!sessionActive || !serial || sessionTakenOver) return;
    let cancelled = false;
    const check = async () => {
      try {
        const d = await deviceApi.get(serial);
        if (cancelled) return;
        const last = d.activeSession?.lastActivityAt;
        if (last) {
          timeoutMinRef.current = d.sessionTimeoutMins ?? timeoutMinRef.current;
          setTermin(new Date(last).getTime() + timeoutMinRef.current * 60_000);
        }
        // Takeover detection: the active session has a different id than ours →
        // someone took over the phone (or an admin forced a release); one session per device.
        const now = d.activeSession?.id ?? null;
        if (mySessionRef.current && now !== mySessionRef.current) {
          holdingRef.current = false;
          setSessionTakenOver(true);
        }
      } catch { /* transient connectivity loss — the old state stays */ }
    };
    void check();
    const h = setInterval(() => void check(), 15_000);
    return () => { cancelled = true; clearInterval(h); };
  }, [sessionActive, serial, sessionTakenOver]);

  // Count down every second between server reads.
  useEffect(() => {
    if (termin == null) { setRemaining(null); return; }
    const tick = () => setRemaining(Math.round((termin - Date.now()) / 1000));
    tick();
    const h = setInterval(tick, 1000);
    return () => clearInterval(h);
  }, [termin]);

  // Idle expiry: at a zero countdown the server already releases the phone (session
  // sweep), so we return the operator to the list — otherwise they'd sit on a dead
  // view where control returns 403.
  useEffect(() => {
    if (sessionActive && !sessionTakenOver && remaining != null && remaining <= 0) {
      markSessionExpired(serial!);
      navigate('/');
    }
  }, [remaining, sessionActive, sessionTakenOver, navigate, serial]);

  const confirmExit = useCallback(() => {
    const to = exitTo;
    setExitTo(null);
    // Optional session feedback — like Android, via the shared feedbackApi (before
    // release, since release closes the session). Empty = exit without saving.
    if (sessionRating != null || sessionComment.trim()) {
      void feedbackApi
        .submit(serial!, { rating: sessionRating, comment: sessionComment.trim() || undefined })
        .catch(() => {});
    }
    if (to) navigate(to); // release fires on unmount
  }, [exitTo, navigate, serial, sessionRating, sessionComment]);

  if (error) return <div className="p-8">
    <p role="alert" className="text-danger-content">{error}</p>
    {providerHint && <p className="mt-2 max-w-prose text-sm text-content-muted">{t('ios.providerHint')}</p>}
    {retryableError && <button className="mt-3 rounded border border-border-subtle px-3 py-2"
      onClick={() => { setSessionTakenOver(false); setTakeoverAttempt(n => n + 1); }}>
      {t('ios.retry')}
    </button>}
  </div>;
  if (!device) return <p className="p-8 text-content-muted">{t('common.loading')}</p>;

  // Screen size in points. We normalize to PORTRAIT (shorter side × longer),
  // because the provider may return dimensions in the orientation from WDA startup
  // (INFO cache SpringBoard.frame) — without normalizing, gesture rotation would drift.
  // [W,H] = dimensions of the current orientation (system panels); gesture mapping in point().
  const widthPt = Math.min(device.displayWidth ?? 393, device.displayHeight ?? 852);
  const heightPt = Math.max(device.displayWidth ?? 393, device.displayHeight ?? 852);
  const [W, H] = horizontal ? [heightPt, widthPt] : [widthPt, heightPt];
  const name = device.marketName ?? device.model ?? serial;
  // Like Android (ScreenViewer): a landscape frame gets ≥half the width — a wide
  // tablet/phone in landscape is much more visible than at ~30%.
  const leftWidth = horizontal ? 'min(58vw, 900px)' : 'min(30vw, 440px)';
  const resumePreview = () => { setVideoFailed(false); setStreamNonce((n) => n + 1); };
  const statusLabel =
    device.status === 'online' ? t('devices.statusOnline')
    : device.status === 'busy' ? t('devices.statusBusy')
    : t('devices.statusOffline');

  function point(e: ReactPointerEvent<HTMLElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    // We send coordinates in the CURRENT orientation (W/H swapped for landscape).
    // The rotation to native portrait is done by the provider based on the real WDA
    // orientation (/rotation → z), because the FastInput agent synthesizes in portrait.
    // This makes both landscape orientations (z=90 and z=270) come out right. See provider-ios.
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  }
  function onDown(e: ReactPointerEvent<HTMLElement>) {
    startRef.current = point(e);
    longPressRef.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    // Holding still ~500ms → long press (context menu).
    if (holdRef.current) clearTimeout(holdRef.current);
    holdRef.current = window.setTimeout(() => {
      const s = startRef.current;
      if (!s) return;
      longPressRef.current = true;
      void iosApi.press(serial!, s.x, s.y).catch(() => {});
    }, 500);
  }
  function onMove(e: ReactPointerEvent<HTMLElement>) {
    const s = startRef.current;
    if (!s || longPressRef.current || holdRef.current == null) return;
    const p = point(e);
    // Movement past the threshold → it's a swipe, not a hold: cancel the timer.
    if (Math.hypot(p.x - s.x, p.y - s.y) >= 8) { clearTimeout(holdRef.current); holdRef.current = null; }
  }
  function onUp(e: ReactPointerEvent<HTMLElement>) {
    if (holdRef.current) { clearTimeout(holdRef.current); holdRef.current = null; }
    const s = startRef.current;
    if (!s) return;
    const p = point(e);
    startRef.current = null;
    if (longPressRef.current) { longPressRef.current = false; return; } // press already sent
    const dist = Math.hypot(p.x - s.x, p.y - s.y);
    if (dist < 8) {
      void iosApi.tap(serial!, s.x, s.y).catch(() => {});
    } else {
      void iosApi.swipe(serial!, s.x, s.y, p.x, p.y, Math.min(400, Math.max(120, dist))).catch(() => {});
    }
  }
  /**
   * Physical keyboard → phone when the preview has focus. Printable chars go
   * through the thin channel (FastInput TEXT, fast); special keys via WDA keys.
   * Cmd/Ctrl/Alt shortcuts are left to the browser.
   */
  function onKey(e: ReactKeyboardEvent<HTMLElement>) {
    // Accessibility navigation mode takes arrows/Enter/Escape for itself.
    if (ax.handleKey(e)) return;
    // Cmd stays with the browser (Cmd+R, Cmd+W…).
    if (e.metaKey) return;
    const spec: Record<string, string> = {
      Backspace: 'backspace', Enter: 'enter', Tab: 'tab', Delete: 'delete', Escape: 'escape',
      ArrowLeft: 'left', ArrowUp: 'up', ArrowRight: 'right', ArrowDown: 'down',
    };
    // We queue — each character is a separate WDA keys (HTTP) call, so we keep the order.
    const send = (fn: () => Promise<unknown>) => {
      keyQueue.current = keyQueue.current.then(fn, fn);
    };
    // Ctrl/Option combos go through with their modifiers: VoiceOver on iOS is driven
    // by Control+Option (VO+→ next item, VO+Space activate). `e.code`, because with
    // Option held macOS turns `e.key` into another character (Option+H = "˙").
    if (e.ctrlKey || e.altKey) {
      const key = iosKeyName(e.code);
      if (!key) return;
      e.preventDefault();
      const modifiers = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift'].filter(Boolean) as ('ctrl' | 'alt' | 'shift')[];
      send(() => iosApi.key(serial!, key, modifiers).catch(() => {}));
      return;
    }
    if (spec[e.key]) { e.preventDefault(); send(() => iosApi.key(serial!, spec[e.key]).catch(() => {})); return; }
    if (e.key.length === 1) { e.preventDefault(); send(() => iosApi.input(serial!, e.key).catch(() => {})); }
  }

  async function pressButton(name: 'home' | 'volumeUp' | 'volumeDown' | 'lock') {
    setNote('');
    try {
      await iosApi.button(serial!, name);
    } catch {
      setNote(t('ios.actionFailed'));
    }
  }
  async function rotate() {
    setNote('');
    try {
      // We don't set landscape optimistically — otherwise the size jumps
      // (grows→shrinks→grows), because the MJPEG frame rotates with a delay.
      // The only source of truth is the real frame (detection effect below).
      await iosApi.orientation(serial!, horizontal ? 'PORTRAIT' : 'LANDSCAPE');
    } catch (err) {
      const refused = err instanceof ApiError && err.body?.code === 'rotation_unavailable';
      setNote(t(refused ? 'ios.rotationUnavailable' : 'ios.rotationFailed'));
    }
  }
  /** iOS system panels: edge gesture (Control Center from the right, Notifications
      from the left). Dismiss — Home. */
  async function panel(kind: 'control' | 'notifications') {
    setNote('');
    try {
      // A short, fast flick for CC — it opens on momentum, the finger doesn't reach
      // the "Now Playing" widget (a longer swipe used to pop up the music player).
      if (kind === 'control') await iosApi.swipe(serial!, W - 20, 2, W - 20, Math.round(H * 0.25), 200);
      else await iosApi.swipe(serial!, Math.round(W * 0.28), 2, Math.round(W * 0.28), Math.round(H * 0.6), 300);
    } catch {
      setNote(t('ios.actionFailed'));
    }
  }
  async function openUrl() {
    const checked = normalizeOpenUrl(urlAddress);
    if (!checked.ok) {
      setUrlError(t(checked.reason === 'blocked_scheme' ? 'tools.urlBlocked' : 'tools.urlInvalid'));
      return;
    }
    setUrlError(null);
    setNote('');
    try {
      await iosApi.openUrl(serial!, checked.url);
    } catch (err) {
      notifyError(t('tools.errUrl'), err);
    }
  }
  async function sendText(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setNote('');
    try {
      await iosApi.input(serial!, text);
      setText('');
    } catch {
      setNote(t('ios.actionFailed'));
    }
  }
  async function dump() {
    setNote('');
    try {
      const blob = await iosApi.screenshot(serial!);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${serial}-${Date.now()}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setNote(t('ios.actionFailed'));
    }
  }
  async function startRecording() {
    setNote('');
    setRecordingLoading(true);
    try {
      await iosApi.startRecording(serial!);
      setRecording(true);
    } catch {
      setNote(t('recording.startFailed'));
    } finally {
      setRecordingLoading(false);
    }
  }
  async function stopRecording() {
    setRecordingLoading(true);
    try {
      const blob = await iosApi.stopRecording(serial!);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ios-recording-${serial}-${Date.now()}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setRecording(false);
    } catch {
      setNote(t('recording.stopFailed'));
    } finally {
      setRecordingLoading(false);
    }
  }
  async function refreshTree() {
    setLoadingTree(true);
    setSelected(null);
    try {
      setTree((await iosApi.source(serial!)) as WdaNode);
    } catch (e) {
      setTree(null);
      // 504 = WDA was too slow on a busy screen, worth a retry; anything else is a real failure.
      setNote(t(e instanceof ApiError && e.status === 504 ? 'ios.treeTimeout' : 'ios.actionFailed'));
    } finally {
      setLoadingTree(false);
    }
  }
  async function refreshInfo() {
    // A second click must not start a parallel read or overwrite
    // fresh data with a late response from the previous request.
    if (readInfoRef.current) return;
    const controller = new AbortController();
    readInfoRef.current = controller;
    setLoadingInfo(true);
    setInfoError('');
    try {
      const result = await iosApi.info(serial!, controller.signal);
      if (!controller.signal.aborted) setInfo(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        const timeout = typeof err === 'object' && err !== null && 'name' in err && err.name === 'TimeoutError'
          || err instanceof ApiError && err.body?.code === 'info_timeout';
        setInfoError(t(timeout ? 'ios.infoTimeout' : 'control.infoFailed'));
      }
    } finally {
      if (readInfoRef.current === controller) {
        readInfoRef.current = null;
        if (!controller.signal.aborted) setLoadingInfo(false);
      }
    }
  }
  /** "Reacquire" after another user took over the phone. */
  async function retakeover() {
    setError('');
    const ownership = ownershipRef.current;
    if (!ownership || ownership.cancelled) return;
    try {
      ownership.pending = iosApi.acquire(ownership.serial);
      const takeover = await ownership.pending as Awaited<ReturnType<typeof iosApi.acquire>>;
      ownership.id = takeover.sessionId ?? null;
      if (ownership.cancelled) return;
      mySessionRef.current = ownership.id;
      setSessionActive(true);
      setNextBooking(takeover.nextBooking ?? null);
      setSessionTakenOver(false);
      holdingRef.current = true;
    } catch (err) {
      if (!ownership.cancelled) takeoverError(err);
    }
  }
  /** "Stay" - bumps activity on the server and pushes the deadline out. */
  async function extendSession() {
    try {
      await deviceApi.keepalive(serial!);
      setTermin(Date.now() + timeoutMinRef.current * 60_000);
    } catch { /* no connectivity - the old deadline stays */ }
  }

  const key = 'px-2.5 py-1 bg-surface hover:bg-surface-raised text-content rounded border border-border-subtle text-xs font-medium transition-colors disabled:opacity-50 shadow-sm';
  const tabClass = (z: Tab) =>
    `px-3 py-1.5 text-sm font-medium border-b-2 transition-colors ${
      tab === z ? 'border-accent-content text-content' : 'border-transparent text-content-muted hover:text-content'
    }`;

  return (
    <div className="h-[calc(100vh-3.5rem-3rem)] flex flex-col">
      {/* Takeover by someone else (or a forced release). */}
      {sessionTakenOver && (
        <div className="mb-3 flex flex-shrink-0 items-center justify-between gap-3 rounded-lg border border-warn-border bg-warn-surface px-3 py-2">
          <div className="min-w-0">
            <p className="text-sm font-medium text-warn-content">{t('control.takenOver')}</p>
            <p className="text-xs text-warn-content">{t('control.takenOverHint')}</p>
          </div>
          <button
            onClick={() => void retakeover()}
            className="shrink-0 rounded-lg bg-brand-navy px-3 py-1.5 text-sm font-medium text-white"
          >
            {t('control.reacquire')}
          </button>
        </div>
      )}
      {/* Another booking will reclaim the phone mid-session - warning. */}
      {!sessionTakenOver && nextBooking && (
        <div className="mb-3 flex-shrink-0 rounded-lg border border-warn-border bg-warn-surface px-3 py-2 text-sm text-warn-content">
          {t('control.willBeReleased', {
            time: new Date(nextBooking.startsAt).toLocaleString(undefined, {
              day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
            }),
            name: nextBooking.by,
          })}
        </div>
      )}
      {/* Split: phone on the left (always), tools on the right - like Android. */}
      <div className="flex gap-4 flex-1 min-h-0">
        {/* LEFT: preview - width by orientation (like Android): portrait ~30%,
            landscape >=half. Without a cap the native MJPEG frame stretched the
            `flex-shrink-0` column and pushed the tool panel right. */}
        <div
          className="flex-shrink-0 flex flex-col items-center min-h-0 transition-[width] duration-200"
          style={{ width: leftWidth }}
        >
          {/* Keyboard state: when the preview has focus, keys go to the phone. */}
          <div
            aria-live="polite"
            className={`mb-1 flex h-4 items-center gap-1 text-[11px] ${previewFocus ? 'text-accent-content font-medium' : 'text-content-faint'}`}
          >
            <span aria-hidden="true">⌨</span>
            {previewFocus ? t('control.keyboardActive') : t('control.keyboardHint')}
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center">
            {videoSrc ? (
              <IosVideoView
                ref={canvasRef}
                src={videoSrc}
                aria-label={name}
                role="img"
                tabIndex={0}
                onPointerDown={(e) => { onDown(e); e.currentTarget.focus(); }}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onKeyDown={onKey}
                onFocus={() => setPreviewFocus(true)}
                onBlur={() => setPreviewFocus(false)}
                onSize={(w, h) => setHorizontal(w > h)}
                onFail={() => setVideoFailed(true)}
                className="block max-h-full max-w-full object-contain rounded-[28px] border-[8px] border-surface-raised bg-black shadow-xl cursor-crosshair touch-none select-none outline-none"
              />
            ) : streamSrc ? (
              <img
                ref={imgRef}
                src={streamSrc}
                alt={name}
                tabIndex={0}
                onPointerDown={(e) => { onDown(e); e.currentTarget.focus(); }}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onKeyDown={onKey}
                onFocus={() => setPreviewFocus(true)}
                onBlur={() => setPreviewFocus(false)}
                onLoad={(e) => { const el = e.currentTarget; if (el.naturalWidth && el.naturalHeight) setHorizontal(el.naturalWidth > el.naturalHeight); }}
                onError={() => setTimeout(resumePreview, 800)}
                className="block max-h-full max-w-full object-contain rounded-[28px] border-[8px] border-surface-raised bg-black shadow-xl cursor-crosshair touch-none select-none outline-none"
                draggable={false}
              />
            ) : (
              <div className="w-52 h-full bg-term-bg rounded-2xl flex items-center justify-center text-content-muted text-sm">
                {t('control.noStream')}
              </div>
            )}
          </div>
          {/* MJPEG in <img> can freeze with no error - manual resume just in case. */}
          <button
            onClick={resumePreview}
            className="mt-1 text-[11px] text-content-muted hover:text-content"
          >
            ⟳ {t('ios.reconnect')}
          </button>
          {/* Accessibility navigation: arrows over the phone's elements (Inspector service). */}
          <div className="mt-2 w-full max-w-xs rounded-lg bg-surface-raised p-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                aria-pressed={ax.active}
                onClick={() => {
                  // Keys reach the mode through the preview — focus it without a tap on the phone.
                  if (!ax.active) (canvasRef.current ?? imgRef.current)?.focus();
                  ax.toggle();
                }}
                disabled={!sessionActive || sessionTakenOver}
                className={`rounded px-2 py-1 font-medium disabled:opacity-50 ${ax.active ? 'bg-brand-navy text-white' : 'bg-surface text-content'}`}
              >
                {t('ios.axNav')}
              </button>
              <label className="flex items-center gap-1 text-content-muted">
                <input type="checkbox" checked={ax.speak} onChange={(e) => ax.setSpeak(e.target.checked)} />
                {t('ios.axNavSpeak')}
              </label>
            </div>
            {ax.active && (
              <>
                <p className="mt-1 text-content-faint">{t('ios.axNavHint')}</p>
                <p aria-live="polite" data-testid="ax-nav-description" className="mt-1 min-h-[1.25rem] font-medium text-content">
                  {ax.error ? t('ios.axNavError') : ax.description}
                </p>
              </>
            )}
          </div>
        </div>

        {/* RIGHT: header + tabs + panel */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="flex items-center justify-between flex-shrink-0">
            <div className="flex items-center gap-3">
              <button
                onClick={() => setExitTo('/')}
                aria-label={t('nav.devices')}
                className="flex items-center justify-center w-8 h-8 rounded-lg text-content-faint hover:text-content hover:bg-surface-raised text-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
              >
                &larr;
              </button>
              <h1 className="text-base font-bold text-content">{name}</h1>
              <span className="text-xs text-content-muted">
                Apple &middot; iOS {device.osVersion ?? '?'}
                {device.displayWidth && device.displayHeight && ` · ${device.displayWidth}x${device.displayHeight}`}
                &middot; {device.serial}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                device.status === 'online' ? 'bg-ok-surface text-ok-content' :
                device.status === 'busy' ? 'bg-warn-surface text-warn-content' :
                'bg-surface-raised text-content-muted'
              }`}>{statusLabel}</span>
            </div>
            <button
              onClick={() => setExitTo('/')}
              className="bg-brand-red hover:bg-brand-red-dark text-white px-3 py-1 rounded-lg text-sm font-medium"
            >
              {t('control.release')}
            </button>
          </div>

          {note && (
            <div className="bg-danger-surface text-danger-content px-3 py-2 rounded-lg mt-2 text-sm flex-shrink-0">
              {note}
            </div>
          )}

          <div className="flex flex-wrap gap-1 pt-2 border-b border-border-subtle flex-shrink-0">
            <button className={tabClass('tools')} onClick={() => setTab('tools')}>
              {t('control.tabTools')}
            </button>
            <button
              className={tabClass('info')}
              onClick={() => { setTab('info'); if (!info) void refreshInfo(); }}
            >
              {t('control.tabInfo')}
            </button>
            <button className={tabClass('apps')} onClick={() => setTab('apps')}>
              {t('control.tabApps')}
            </button>
            <button className={tabClass('accessibility')} onClick={() => setTab('accessibility')}>
              {t('control.tabA11y')}
            </button>
            <button className={tabClass('logs')} onClick={() => setTab('logs')}>
              {t('ios.tabLogs')}
            </button>
            <button className={tabClass('inspector')} onClick={() => setTab('inspector')}>
              {t('ios.tabInspector')}
            </button>
          </div>

          <div className="flex-1 bg-surface rounded-b-xl shadow-sm border border-t-0 border-border-subtle p-4 overflow-auto min-h-0">
            {tab === 'accessibility' && <IosAccessibility serial={serial!} canControl={sessionActive && !sessionTakenOver} />}
            {tab === 'tools' && (
              <div>
                <h3 className="text-sm font-medium text-content mb-2">{t('control.deviceControls')}</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="bg-surface-raised rounded-lg p-2.5">
                    <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('ios.groupButtons')}</p>
                    <div className="flex flex-wrap gap-1">
                      <button className={key} onClick={() => void pressButton('home')}>● Home</button>
                      <button className={key} title={t('ios.volumeUp')} onClick={() => void pressButton('volumeUp')}>Vol +</button>
                      <button className={key} title={t('ios.volumeDown')} onClick={() => void pressButton('volumeDown')}>Vol −</button>
                      <button className={key} onClick={() => void pressButton('lock')}>{t('ios.lock')}</button>
                    </div>
                  </div>
                  <div className="bg-surface-raised rounded-lg p-2.5">
                    <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('control.groupScreen')}</p>
                    <div className="flex flex-wrap items-center gap-1">
                      <button className={key} onClick={() => void rotate()}>{t('control.rotate')}</button>
                      <span className="self-center text-[11px] font-medium text-content-muted pl-0.5 pr-2">
                        {horizontal ? t('control.landscape') : t('control.portrait')}
                      </span>
                      <button className={key} onClick={() => void dump()}>⤓ {t('ios.screenshot')}</button>
                      <button
                        className={key}
                        onClick={() => void (recording ? stopRecording() : startRecording())}
                        disabled={recordingLoading}
                      >
                        {recordingLoading
                          ? t('recording.starting')
                          : recording
                            ? `■ ${t('recording.stop')}`
                            : `● ${t('recording.start')}`}
                      </button>
                    </div>
                  </div>
                  <div className="bg-surface-raised rounded-lg p-2.5">
                    <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('ios.groupPanels')}</p>
                    <div className="flex flex-wrap gap-1">
                      <button className={key} onClick={() => void panel('control')}>{t('ios.panelControl')}</button>
                      <button className={key} onClick={() => void panel('notifications')}>{t('ios.panelNotifications')}</button>
                    </div>
                  </div>
                </div>

                <form onSubmit={(e) => { e.preventDefault(); void openUrl(); }} className="mt-4">
                  <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('tools.openUrl')}</p>
                  <div className="flex gap-2">
                    {/* type="text", not "url": the browser's own check rejected "example.com"
                        with an unstyled bubble; normalizeOpenUrl decides instead. */}
                    <input
                      type="text" inputMode="url" autoCapitalize="off" spellCheck={false}
                      value={urlAddress} onChange={(e) => { setUrlAddress(e.target.value); setUrlError(null); }}
                      placeholder="https://…"
                      aria-label={t('tools.openUrl')}
                      aria-invalid={urlError ? true : undefined}
                      aria-describedby={urlError ? 'ios-open-url-error' : undefined}
                      className={`flex-1 rounded-lg border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-red ${urlError ? 'border-danger-border' : 'border-border-strong'}`}
                    />
                    <button type="submit" className={key} disabled={!urlAddress.trim()}>{t('tools.open')}</button>
                  </div>
                  {urlError && <p id="ios-open-url-error" className="mt-1 text-xs text-danger-content">{urlError}</p>}
                </form>

                <form onSubmit={sendText} className="mt-4">
                  <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('ios.typeText')}</p>
                  <div className="flex gap-2">
                    <input
                      value={text} onChange={(e) => setText(e.target.value)}
                      placeholder={t('ios.typePlaceholder')}
                      className="flex-1 rounded-lg border border-border-strong px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-red"
                    />
                    <button type="submit" className={key}>{t('ios.typeSend')}</button>
                  </div>
                </form>
              </div>
            )}

            {tab === 'inspector' && (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-3">
                  <button className={key} onClick={() => void refreshTree()} disabled={loadingTree}>
                    ⟳ {t('ios.inspectorRefresh')}
                  </button>
                  <span className="text-xs text-content-muted">{t('ios.inspectorHint')}</span>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_240px]">
                  <div className="max-h-[60vh] overflow-auto rounded-lg border border-border-subtle p-2">
                    {loadingTree ? (
                      <p className="text-sm text-content-muted">{t('common.loading')}</p>
                    ) : tree ? (
                      <Branch w={tree} depth={0} selected={selected} onSelect={setSelected} />
                    ) : (
                      <p className="text-sm text-content-muted">{t('ios.inspectorEmpty')}</p>
                    )}
                  </div>
                  {selected && (
                    <div className="h-fit rounded-lg border border-border-subtle p-3 space-y-1">
                      <Attribute k="type" v={(selected.type ?? '').replace('XCUIElementType', '')} />
                      <Attribute k="name" v={selected.name} />
                      <Attribute k="label" v={selected.label} />
                      <Attribute k="value" v={selected.value} />
                      <Attribute k="enabled" v={selected.isEnabled} />
                      <Attribute k="visible" v={selected.isVisible} />
                      {selected.rect && (
                        <Attribute
                          k="rect"
                          v={`${selected.rect.x},${selected.rect.y} · ${selected.rect.width}×${selected.rect.height}`}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'info' && (
              <div className="space-y-4">
                <button className={key} onClick={() => void refreshInfo()} disabled={loadingInfo}>
                  ⟳ {t('ios.infoRefresh')}
                </button>
                {infoError && <p role="alert" className="text-sm text-danger-content">{infoError}</p>}
                {info?.missingSections?.length > 0 && <p role="status" className="text-sm text-content-muted">{t('ios.infoPartial')}</p>}
                {loadingInfo && !info ? (
                  <p className="text-sm text-content-muted">{t('common.loading')}</p>
                ) : info ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {info.battery && (
                      <div className="bg-surface-raised rounded-lg p-3">
                        <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('control.sectionBattery')}</p>
                        <Row k={t('control.batteryLevel')} v={info.battery.level != null ? `${info.battery.level}%` : null} />
                        <Row k={t('ios.infoCharging')} v={info.battery.charging ? t('common.yes') : t('common.no')} />
                        <Row k={t('ios.infoOnPower')} v={info.battery.external ? t('common.yes') : t('common.no')} />
                      </div>
                    )}
                    {info.storage && (
                      <div className="bg-surface-raised rounded-lg p-3">
                        <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('control.sectionMemory')}</p>
                        <Row k={t('ios.infoFree')} v={gb(info.storage.freeBytes)} />
                        <Row k={t('ios.infoUsed')} v={gb(info.storage.totalBytes - info.storage.freeBytes)} />
                        <Row k="Σ" v={gb(info.storage.totalBytes)} />
                      </div>
                    )}
                    <div className="bg-surface-raised rounded-lg p-3 sm:col-span-2">
                      <p className="text-[10px] text-content-faint uppercase tracking-wider mb-1.5">{t('ios.infoHardware')}</p>
                      <Row k={t('devices.colModel')} v={info.marketName ?? info.productType} />
                      <Row k={t('ios.infoName')} v={info.deviceName} />
                      <Row k={t('ios.infoOs')} v={info.osVersion ? `${info.osVersion} (${info.buildVersion ?? '—'})` : null} />
                      <Row k={t('ios.infoCpu')} v={info.cpu} />
                      <Row k={t('ios.infoModelNumber')} v={info.modelNumber} />
                      <Row k={t('ios.infoRegion')} v={info.region} />
                      <Row k={t('ios.infoTimeZone')} v={info.timeZone} />
                      <Row k={t('ios.infoWifi')} v={info.wifiAddress} />
                      <Row k={t('devices.colSerial')} v={serial} />
                    </div>
                  </div>
                ) : (
                  !infoError && <p className="text-sm text-content-muted">{t('control.infoFailed')}</p>
                )}
              </div>
            )}

            {tab === 'apps' && <AppsTab serial={serial!} />}
            {tab === 'logs' && <LogsTab serial={serial!} />}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={exitTo !== null}
        title={t('ios.leaveTitle')}
        confirmLabel={t('ios.leaveConfirm')}
        cancelLabel={t('ios.leaveStay')}
        destructive
        maxWidthClass="max-w-md"
        onConfirm={confirmExit}
        onCancel={() => setExitTo(null)}
      >
        <p>{t('control.confirmRelease')}</p>
        {/* Optional session feedback - 1:1 with Android; empty = exit without saving. */}
        <div className="mt-4 border-t border-border-subtle pt-4">
          <p className="text-center text-sm font-medium text-content">{t('feedback.rateSession')}</p>
          <div
            className="mt-2 flex items-center justify-center gap-1"
            role="group"
            aria-label={t('feedback.rateSession')}
            onMouseLeave={() => setHighlightedRating(null)}
          >
            {[1, 2, 3, 4, 5].map((n) => {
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

      {/* Idle auto-release warning - "Stay" bumps activity. Dismissing
          (Esc/backdrop) also counts as "stay". */}
      <ConfirmDialog
        open={sessionActive && remaining != null && remaining <= 120}
        title={t('control.idleTitle')}
        confirmLabel={t('control.idleStay')}
        onConfirm={extendSession}
        onCancel={extendSession}
      >
        <p>{t('control.idleBody')}</p>
        <p className="mt-3 text-3xl font-bold text-content tabular-nums">{formatSec(Math.max(0, remaining ?? 0))}</p>
        <p className="text-[11px] text-content-faint">{t('control.idleCountdown')}</p>
      </ConfirmDialog>
    </div>
  );
}
