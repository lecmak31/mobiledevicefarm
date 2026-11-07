import { notifyError } from '../lib/notices.js';
import { useState, useEffect, useRef } from 'react';
import DeviceHealth from '../components/device/DeviceHealth.js';
import SimBadge, { type StanSim } from '../components/device/SimBadge.js';
import { Link, useNavigate } from 'react-router';
import { deviceApi } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import { useAuth } from '../lib/auth-context.js';
import {
  peekFailedRelease,
  clearFailedRelease,
} from '../lib/release-failure.js';
import {
  peekSessionExpired,
  clearSessionExpired,
} from '../lib/session-expired.js';
import { roleHasPermission } from '@mdf/shared';

interface Device {
  id: string;
  serial: string;
  platform: string;
  model: string | null;
  manufacturer: string | null;
  osVersion: string | null;
  sdkVersion: string | null;
  abi: string | null;
  /** Device form factor computed by the provider; null = not yet known. */
  formFactor?: 'tablet' | 'phone' | null;
  status: string;
  /** Retirement marker (phone detached permanently); null = active. */
  retiredAt?: string | null;
  displayWidth: number | null;
  sim?: StanSim | null;
  displayHeight: number | null;
  tags: string[] | null;
  /** The pool the device belongs to; null means no assignment. */
  poolName?: string | null;
  /** True only for an admin — others don't see unassigned devices. */
  unassigned?: boolean;
  metadata: Record<string, any> | null;
  batteryLevel: number | null;
  batteryPowered: boolean | null;
  batteryTemperature: number | null;
  storageUsedPercent: number | null;
  usedBy: {
    userName: string;
    userEmail: string;
    startedAt: string;
  } | null;
  /** Booking active right now — blocks takeover by others. */
  bookedBy: {
    userName: string;
    userEmail: string;
    startsAt: string;
    endsAt: string;
    note: string | null;
    mine: boolean;
  } | null;
  /** Nearest booking within a few hours — doesn't block, but limits the time. */
  nextBooking: {
    userName: string;
    userEmail: string;
    startsAt: string;
    endsAt: string;
    note: string | null;
    mine: boolean;
  } | null;
}

/**
 * Remembered hiding of offline phones — per account.
 *
 * The choice should survive a refresh, since the list is left open all day. It's
 * stored under an account key because one machine serves several logins: an admin
 * glances at the list, then a tester sits down. Without separation one account's
 * decision became the other's setting — a tester arrived to find offline phones
 * shown "by default" even though the default for them was to hide.
 */
function hideKey(userId: string | undefined): string {
  return `mdf.devices.hideOffline:${userId ?? 'anon'}`;
}

/**
 * The toggle's initial state depends on why someone is here.
 *
 * A tester looks for a phone to grab — dead hardware is noise to them and can sit
 * on the list for weeks, so by default they don't see it. An admin is responsible
 * for that hardware, so the same device is information, not clutter: for them
 * offline shows from the start.
 *
 * An explicit choice wins over the default in both directions — only the absence
 * of a saved value means "nobody has decided yet".
 */
function readHidden(hardwareKeeper: boolean, userId: string | undefined): boolean {
  try {
    const saved = localStorage.getItem(hideKey(userId));
    if (saved !== null) return saved === '1';
  } catch {
    // Private window or blocked site data — the default setting stays.
  }
  return !hardwareKeeper;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function DeviceList() {
  const t = useT();
  const navigate = useNavigate();
  const { user } = useAuth();
  /**
   * Whether there's any point entering a device at all.
   *
   * The phone screen without control permission shows neither the preview nor the
   * tools — just entering ended in a refusal and a message that led nowhere. Since
   * there's nothing to do there, we don't lead the user there: the row stops being
   * clickable, and we state the reason once, above the list.
   */
  const canControl = roleHasPermission(
    (user?.role ?? 'viewer') as never,
    'device:control'
  );
  const [devices, setDevices] = useState<Device[]>([]);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [releaseFor, setReleaseFor] = useState<Device | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeFor, setRevokeFor] = useState<Device | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  // Platform ('all' | 'android' | 'ios') and OS version filters. Both are
  // device attributes we already have, so they filter client-side.
  const [platformFilter, setPlatformFilter] = useState<string>('all');
  const [osFilter, setOsFilter] = useState<string>('all');
  /**
   * "Manages devices", not "is named admin": the same rule still decides if a
   * hardware-caretaker role is added later.
   */
  const hardwareKeeper = roleHasPermission(
    (user?.role ?? 'viewer') as never,
    'device:manage'
  );
  const [hideOffline, setHideOffline] = useState<boolean>(() =>
    readHidden(hardwareKeeper, user?.id)
  );


  /**
   * We save only on click, not on entering the list.
   *
   * Saving from mere display would cement the default as a "user decision" — and a
   * tester who glanced at the list once would be stuck with it forever, even after
   * later getting a hardware-caretaker role.
   */
  function toggleHidden() {
    const fresh = !hideOffline;
    setHideOffline(fresh);
    try {
      localStorage.setItem(hideKey(user?.id), fresh ? '1' : '0');
    } catch {
      // A failed write doesn't break the list — the choice just won't survive a refresh.
    }
  }

  /**
   * A phone that couldn't be released on leaving its screen.
   *
   * We peek on first render and clear in an effect. Split because a clearing read
   * would lose the message under strict mode's doubled render, and setting state in
   * the effect adds a cascading render.
   */
  const [failedRelease] = useState(peekFailedRelease);
  const [sessionExpired] = useState(peekSessionExpired);
  useEffect(() => {
    clearFailedRelease();
    clearSessionExpired();
  }, []);

  /**
   * Custom name set directly on the list.
   *
   * Before, the name could only be changed on the phone screen — and entering it
   * ACQUIRES the device and ends with post-session cleanup. Naming the whole farm
   * meant as many acquisitions as phones, for a purely descriptive action. The list
   * is the only place that shows them all at once.
   */
  const [editing, setEditing] = useState<{ serial: string; value: string } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  async function saveName() {
    if (!editing) return;
    const { serial, value } = editing;
    setEditing(null);
    setSaving(serial);
    try {
      const freshOne = value.trim();
      await deviceApi.update(serial, { customName: freshOne });
      // We refresh locally instead of waiting for the next list poll: a name change
      // should be visible immediately, since names are usually assigned in batches.
      setDevices((previous) =>
        previous.map((d) =>
          d.serial === serial
            ? { ...d, metadata: { ...(d.metadata ?? {}), customName: freshOne || undefined } }
            : d
        )
      );
    } catch {
      // The name isn't critical — on failure the old one stays and it's visible
      // right away, since the field reverts to its previous value.
    } finally {
      setSaving(null);
    }
  }

  // The "Retired" tab fetches a different set (the server omits retired by
  // default), and the interval closes over the first `loadDevices` — the ref
  // carries the current choice into that closed-over copy.
  const statusFilterRef = useRef(statusFilter);
  statusFilterRef.current = statusFilter;

  useEffect(() => {
    loadDevices();
    const interval = setInterval(loadDevices, 3_000);
    return () => clearInterval(interval);
  }, []);

  // Switching to/from "Retired" changes the query — we refresh immediately,
  // without waiting for the next interval tick.
  useEffect(() => {
    loadDevices();
  }, [statusFilter]);

  async function loadDevices() {
    try {
      const revoked = statusFilterRef.current === 'retired';
      const data = await deviceApi.list(revoked ? { retired: 'true' } : undefined);
      setDevices(data.devices);
    } catch (err) {
      console.error('Failed to load devices', err);
    } finally {
      setLoading(false);
    }
  }

  /**
   * Retire a permanently detached phone (hardware caretaker, offline only).
   * History stays; if the phone returns, the subscriber un-retires it on its own.
   */
  // App dialog instead of the native confirm — see the modal at the bottom of the list.
  function revokeDevice(d: Device) {
    setRevokeFor(d);
  }

  async function doWithdraw(d: Device) {
    setRevokeFor(null);
    setRevoking(d.serial);
    try {
      await deviceApi.retire(d.serial);
    } catch (err) {
      notifyError(t('devices.retireFailed', { serial: d.serial }), err);
    } finally {
      await loadDevices();
      setRevoking(null);
    }
  }

  async function restoreDevice(d: Device) {
    setRevoking(d.serial);
    try {
      await deviceApi.restore(d.serial);
    } catch (err) {
      notifyError(t('devices.retireFailed', { serial: d.serial }), err);
    } finally {
      await loadDevices();
      setRevoking(null);
    }
  }

  /**
   * A hardware caretaker releasing someone else's phone.
   *
   * It interrupts their work, so we ask for confirmation and say plainly whom it
   * affects. The server logs it as a forced release, and the working person is
   * kicked off the screen with a "session expired" message.
   */
  // Opens an app dialog (not the native confirm) — interrupting someone's work
  // should look like the rest of the panel, not a system popup.
  function forceRelease(d: Device) {
    setReleaseFor(d);
  }

  async function doRelease(d: Device) {
    setReleaseFor(null);
    setReleasing(d.serial);
    try {
      await deviceApi.release(d.serial);
    } catch (err) {
      notifyError(t('devices.forceReleaseFailed', { serial: d.serial }), err);
    } finally {
      // Refresh either way — the list should show the phone's real state,
      // regardless of whether the release succeeded.
      await loadDevices();
      setReleasing(null);
    }
  }

  // OS label matching the "System" column: "iOS 27.0" / "Android 16".
  // Anything that isn't iOS is shown as Android, same as the row rendering.
  function osLabel(d: Device): string {
    return `${d.platform === 'ios' ? 'iOS' : 'Android'} ${d.osVersion ?? '?'}`;
  }

  const filtered = devices.filter((d) => {
    // Hiding only applies to the "all" view. Clicking the Offline tab
    // is an explicit request to see those phones, so it beats hiding —
    // otherwise the tab would show an empty list and look broken.
    if (hideOffline && statusFilter === 'all' && d.status === 'offline') return false;
    // "Retired" is a separate set from the server (by retiredAt), not by status —
    // we don't apply status matching here.
    if (statusFilter !== 'all' && statusFilter !== 'retired' && d.status !== statusFilter) {
      return false;
    }
    // Platform: 'ios' vs everything else (matches the Android/iOS row label).
    if (platformFilter !== 'all') {
      const isIos = d.platform === 'ios';
      if (platformFilter === 'ios' ? !isIos : isIos) return false;
    }
    // OS: by the same label shown in the System column.
    if (osFilter !== 'all' && osLabel(d) !== osFilter) return false;
    if (!filter) return true;
    const q = filter.toLowerCase();
    const customName = d.metadata?.customName as string | undefined;
    return (
      d.serial.toLowerCase().includes(q) ||
      d.model?.toLowerCase().includes(q) ||
      d.manufacturer?.toLowerCase().includes(q) ||
      d.osVersion?.includes(q) ||
      d.usedBy?.userName.toLowerCase().includes(q) ||
      d.tags?.some(tag => tag.toLowerCase().includes(q)) ||
      // By the localized label (Phone/Tablet), so the filter works in the UI
      // language, not just the raw 'phone'/'tablet' value.
      (!!d.formFactor && t(d.formFactor === 'tablet' ? 'devices.tablet' : 'devices.phone').toLowerCase().includes(q)) ||
      customName?.toLowerCase().includes(q)
    );
  });

  const counts = {
    total: devices.length,
    online: devices.filter((d) => d.status === 'online').length,
    busy: devices.filter((d) => d.status === 'busy').length,
    offline: devices.filter((d) => d.status === 'offline').length,
    android: devices.filter((d) => d.platform !== 'ios').length,
    ios: devices.filter((d) => d.platform === 'ios').length,
  };

  // Systems present for the chosen platform — the "System" dropdown options.
  // Sorted naturally so versions read 9, 10, 16 (as plain strings: 10, 16, 9).
  const osOptions = Array.from(
    new Set(
      devices
        .filter((d) =>
          platformFilter === 'all'
            ? true
            : platformFilter === 'ios'
              ? d.platform === 'ios'
              : d.platform !== 'ios'
        )
        .map(osLabel)
    )
  ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  function statusLabel(status: string): string {
    if (status === 'online') return t('devices.statusOnline');
    if (status === 'busy') return t('devices.statusBusy');
    if (status === 'offline') return t('devices.statusOffline');
    return status;
  }

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-2xl font-bold text-content">{t('devices.title')}</h1>
          {/* We state the reason once, above the list — not on every row. */}
          {!canControl && (
            <p className="text-sm text-warn-content mt-1">
              {t('devices.viewOnly', { role: user?.role ?? '' })}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 mt-1">
            {[
              { key: 'all', label: `${t('common.all')} (${counts.total})`, color: '' },
              { key: 'online', label: `${t('devices.countOnline')} (${counts.online})`, color: 'text-ok-content' },
              { key: 'busy', label: `${t('devices.countBusy')} (${counts.busy})`, color: 'text-warn-content' },
              { key: 'offline', label: `${t('devices.countOffline')} (${counts.offline})`, color: 'text-content-faint' },
              // The "Retired" tab only for the hardware caretaker — they retire and
              // restore them. No count: the normal list doesn't carry retired
              // devices, so we don't know the number without a separate query.
              ...(hardwareKeeper
                ? [{ key: 'retired', label: t('devices.countRetired'), color: 'text-content-faint' }]
                : []),
            ].map((s) => (
              <button
                key={s.key}
                onClick={() => setStatusFilter(s.key)}
                className={`text-xs font-medium px-2 py-0.5 rounded transition-colors ${
                  statusFilter === s.key
                    ? 'bg-brand-navy text-white'
                    : `${s.color || 'text-content-muted'} hover:bg-surface-raised`
                }`}
              >
                {s.label}
              </button>
            ))}

            {/* The counters above the list show the farm's state, not the view's —
                so hiding doesn't change the tab numbers. Phones hidden from view
                still report in "Needs attention", so hiding tidies the list
                rather than sweeping the problem away. */}
            {counts.offline > 0 && (
              /*
                A toggle, not a labeled button: this is a view state that stays on,
                not a one-off action. The `switch` role with `aria-checked` tells a
                screen reader the same thing the look tells the eye.

                The label doesn't change — the toggle state does. A label jumping
                between "hide" and "show" forces re-reading it each time to guess
                what's happening.
              */
              <button
                type="button"
                role="switch"
                aria-checked={!hideOffline}
                onClick={toggleHidden}
                title={t('devices.toggleOfflineHint')}
                className="flex items-center gap-1.5 text-xs font-medium text-content-muted hover:text-content transition-colors"
              >
                {/* `shrink-0`: the toggle track is a flex item, so in a narrow
                    window it yielded space to the adjacent label and squeezed from
                    28px to 16 — measured at a 420px window. */}
                <span
                  className={`inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                    hideOffline ? 'bg-border-strong' : 'bg-brand-navy'
                  }`}
                >
                  <span
                    // `brand-content` is text on the brand — white in light theme,
                    // light gray in dark. The knob must be visible on both tracks:
                    // gray and navy.
                    className={`h-3 w-3 rounded-full bg-brand-content shadow-sm transition-transform ${
                      hideOffline ? 'translate-x-0' : 'translate-x-3'
                    }`}
                  />
                </span>
                {t('devices.showOffline', { count: String(counts.offline) })}
              </button>
            )}

            {/* Platform + OS — orthogonal to status. Both attributes already ride
                on the device, so the filter is client-side and needs no new API. */}
            <span className="w-px h-4 self-center bg-border-subtle" aria-hidden="true" />
            <span className="text-xs text-content-faint">{t('devices.platform')}</span>
            {[
              { key: 'all', label: t('common.all') },
              { key: 'android', label: `Android (${counts.android})` },
              { key: 'ios', label: `iOS (${counts.ios})` },
            ].map((p) => (
              <button
                key={p.key}
                onClick={() => {
                  setPlatformFilter(p.key);
                  // OS options depend on the platform, so a stale pick would
                  // silently show nothing — reset it when the platform changes.
                  setOsFilter('all');
                }}
                className={`text-xs font-medium px-2 py-0.5 rounded transition-colors ${
                  platformFilter === p.key
                    ? 'bg-brand-navy text-white'
                    : 'text-content-muted hover:bg-surface-raised'
                }`}
              >
                {p.label}
              </button>
            ))}
            <select
              value={osFilter}
              onChange={(e) => setOsFilter(e.target.value)}
              aria-label={t('devices.colOs')}
              className="text-xs border border-border-strong rounded px-2 py-1 bg-surface text-content focus:outline-none focus:ring-2 focus:ring-brand-red"
            >
              <option value="all">{t('devices.allSystems')}</option>
              {osOptions.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </div>
        </div>

        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('devices.searchPlaceholder')}
          className="px-3 py-1.5 border border-border-strong rounded-lg w-72 text-sm focus:outline-none focus:ring-2 focus:ring-brand-red focus:border-transparent"
        />
      </div>

      {/* Release failure: the phone appears below as busy, and this says why.
          No dismiss — the message disappears on the next return to the list
          anyway, and until then it describes a state that's visible. */}
      {failedRelease && (
        <div className="bg-warn-surface border border-warn-border text-warn-content px-3 py-2 rounded-lg mb-3 text-sm">
          {t('devices.releaseFailed', { serial: failedRelease })}
        </div>
      )}

      {/* Session expired/ended: the control screen exited here after the provider
          closed the stream (idle timeout or release). */}
      {sessionExpired && (
        <div className="bg-warn-surface border border-warn-border text-warn-content px-3 py-2 rounded-lg mb-3 text-sm">
          {t('devices.sessionExpired', { serial: sessionExpired })}
        </div>
      )}

      {/* Table */}
      {loading ? (
        <p className="text-content-muted text-sm">{t('common.loading')}</p>
      ) : filtered.length === 0 ? (
        <p className="text-content-muted text-sm">{t('devices.empty')}</p>
      ) : (
        <div className="bg-surface rounded-xl shadow-sm border border-border-subtle overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-surface-raised border-b border-border-subtle">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted w-8"></th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colModel')}</th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colSerial')}</th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colOs')}</th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colScreen')}</th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colSim')}</th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colHealth')}</th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colStatus')}</th>
                <th className="text-left px-4 py-2.5 font-medium text-content-muted">{t('devices.colUser')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {filtered.map((device) => {
                // Someone else's booking blocks takeover at the API (409 'booked'),
                // so the row must not look available or invite a click — otherwise
                // the only feedback is an error after entering the device.
                const bookedByOther = Boolean(device.bookedBy && !device.bookedBy.mine);
                const available = device.status === 'online' && !bookedByOther;
                // A phone can be free yet not takeable by this role — we dim by
                // device state but compute clickability separately, so the list
                // doesn't look dead.
                const clickable = available && canControl;
                /*
                  The row stays a table row.
                  Before, an available device rendered as a <Link>, i.e. an <a>
                  straight in <tbody> with cells inside — the layout held only on
                  `display: table-row`, the table structure was invalid, and screen
                  readers lost it.

                  Whole-row clickability stays for the mouse, while the device-name
                  link provides keyboard access and is what the reader announces.
                */
                const rowProps = clickable
                  ? {
                      className:
                        'hover:bg-surface-raised cursor-pointer transition-colors',
                      onClick: () =>
                        navigate(
                          device.platform === 'ios'
                            ? `/ios/${device.serial}`
                            : `/devices/${device.serial}`
                        ),
                    }
                  : { className: 'opacity-50' };

                return (
                  <tr key={device.id} {...rowProps}>
                    <td className="px-4 py-2.5">
                      <span className={`inline-block w-2.5 h-2.5 rounded-full ${
                        device.status === 'online' ? 'bg-ok-content' :
                        device.status === 'busy' ? 'bg-warn-content' :
                        'bg-border-strong'
                      }`} />
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-content flex items-center gap-1.5">
                        {editing?.serial === device.serial ? (
                          /*
                            We stop all events: clicking the row enters the phone
                            screen, i.e. ACQUIRES it — and naming has nothing to do
                            with working on the device.
                          */
                          <input
                            type="text"
                            autoFocus
                            value={editing.value}
                            onChange={(e) => setEditing({ serial: device.serial, value: e.target.value })}
                            onClick={(e) => e.stopPropagation()}
                            onBlur={saveName}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Enter') saveName();
                              if (e.key === 'Escape') setEditing(null);
                            }}
                            placeholder={device.model ?? device.serial}
                            maxLength={64}
                            className="w-44 border border-border-strong rounded px-1.5 py-0.5 text-sm font-normal"
                          />
                        ) : clickable ? (
                          <Link
                            to={
                              device.platform === 'ios'
                                ? `/ios/${device.serial}`
                                : `/devices/${device.serial}`
                            }
                            onClick={(e) => e.stopPropagation()}
                            className="hover:underline"
                          >
                            {(device.metadata?.customName as string) || device.model || t('common.none')}
                          </Link>
                        ) : (
                          (device.metadata?.customName as string) || device.model || t('common.none')
                        )}

                        {hardwareKeeper && editing?.serial !== device.serial && (
                          <button
                            type="button"
                            title={t('devices.renameHint')}
                            aria-label={t('devices.rename', {
                              name: (device.metadata?.customName as string) || device.model || device.serial,
                            })}
                            disabled={saving === device.serial}
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditing({
                                serial: device.serial,
                                value: (device.metadata?.customName as string) ?? '',
                              });
                            }}
                            className="text-content-faint hover:text-content text-xs leading-none disabled:opacity-40"
                          >
                            ✎
                          </button>
                        )}
                      </div>
                      <div className="text-xs text-content-faint">
                        {device.manufacturer}
                        {device.metadata?.customName && device.model && (
                          <span className="ml-1 text-content-faint">({device.model})</span>
                        )}
                        {/* Phone or tablet in the model column, not the screen
                            column: resolution can be empty, the model is always
                            there. We mark tablets with a badge; phones stay quiet. */}
                        {device.formFactor === 'tablet' && (
                          <span className="ml-1.5 align-middle text-[10px] bg-brand-navy/15 text-content px-1.5 py-0.5 rounded">
                            {t('devices.tablet')}
                          </span>
                        )}
                        {device.formFactor === 'phone' && (
                          <span className="ml-1">· {t('devices.phone')}</span>
                        )}
                      </div>
                      {/*
                        A marker visible only to an admin: everyone else sees only
                        assigned devices, so a "whose" label would be noise to them.
                        We highlight unassigned ones more strongly, since this is the
                        only place anyone is meant to decide about them.
                      */}
                      {device.unassigned ? (
                        <div className="mt-0.5">
                          <span className="text-[10px] bg-warn-surface text-warn-content border border-warn-border px-1.5 py-0.5 rounded">
                            {t('devices.unassigned')}
                          </span>
                        </div>
                      ) : device.poolName ? (
                        <div className="mt-0.5">
                          <span className="text-[10px] text-content-faint">{device.poolName}</span>
                        </div>
                      ) : null}
                      {device.tags && device.tags.length > 0 && (
                        <div className="flex gap-1 mt-0.5">
                          {device.tags.map(tag => (
                            <span key={tag} className="text-[10px] bg-info-surface text-info-content px-1.5 py-0.5 rounded">{tag}</span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-content-muted">{device.serial}</td>
                    <td className="px-4 py-2.5 text-content-muted">
                      {device.platform === 'ios' ? 'iOS' : 'Android'} {device.osVersion ?? '?'}
                      {device.platform !== 'ios' && (
                        <span className="text-xs text-content-faint ml-1">SDK {device.sdkVersion}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-content-muted">
                      {device.displayWidth && device.displayHeight
                        ? `${device.displayWidth}x${device.displayHeight}`
                        : t('common.none')}
                    </td>
                    <td className="px-4 py-2.5">
                      <SimBadge sim={device.sim as StanSim | null} />
                    </td>
                    <td className="px-4 py-2.5">
                      <DeviceHealth
                        batteryLevel={device.batteryLevel}
                        batteryPowered={device.batteryPowered}
                        batteryTemperature={device.batteryTemperature}
                        storageUsedPercent={device.storageUsedPercent}
                      />
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                        device.status === 'online' ? 'bg-ok-surface text-ok-content' :
                        device.status === 'busy' ? 'bg-warn-surface text-warn-content' :
                        'bg-surface-raised text-content-muted'
                      }`}>
                        {statusLabel(device.status)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-content-muted">
                      {statusFilter === 'retired' ? (
                        <button
                          type="button"
                          onClick={() => restoreDevice(device)}
                          disabled={revoking === device.serial}
                          className="text-xs text-info-content hover:underline disabled:opacity-50"
                        >
                          {revoking === device.serial
                            ? t('common.loading')
                            : t('devices.restore')}
                        </button>
                      ) : device.usedBy ? (
                        <span className="inline-flex items-center gap-2">
                          {/* Who holds the phone — a badge with the login (chip with
                              a person icon). The filled badge distinguishes "who" (a
                              label) from the adjacent "Release" (a red action link),
                              which used to look almost the same. Email in the tooltip. */}
                          <span
                            className="inline-flex items-center gap-1 rounded-full bg-brand-navy/15 text-content px-2 py-0.5 text-xs font-medium"
                            title={device.usedBy.userEmail}
                          >
                            <svg viewBox="0 0 16 16" className="w-3 h-3 opacity-70" fill="currentColor" aria-hidden="true">
                              <circle cx="8" cy="5" r="3" />
                              <path d="M2 14c0-3 2.7-5 6-5s6 2 6 5v1H2z" />
                            </svg>
                            {device.usedBy.userName}
                          </span>
                          {hardwareKeeper && (
                            <button
                              type="button"
                              onClick={() => forceRelease(device)}
                              disabled={releasing === device.serial}
                              className="text-xs text-danger-content hover:underline disabled:opacity-50"
                              title={t('devices.forceReleaseHint')}
                            >
                              {releasing === device.serial
                                ? t('common.loading')
                                : t('devices.forceRelease')}
                            </button>
                          )}
                        </span>
                      ) : device.bookedBy ? (
                        // A booking without an active session: the device sits free
                        // but is reserved — without this the user only learned of it
                        // after a takeover was refused.
                        <span
                          className={device.bookedBy.mine ? 'text-info-content' : 'text-accent-content'}
                          title={[
                            device.bookedBy.mine
                              ? t('bookings.mine')
                              : `${t('control.booked')} ${t('control.bookedBy', { name: device.bookedBy.userEmail })}`,
                            device.bookedBy.note,
                          ].filter(Boolean).join(' — ')}
                        >
                          {device.bookedBy.mine ? t('bookings.mine') : device.bookedBy.userName}
                          <span className="text-content-faint ml-1">
                            {t('devices.freeUntil', { time: formatTime(device.bookedBy.endsAt) })}
                          </span>
                        </span>
                      ) : device.nextBooking ? (
                        // The device is free, but not for long. The schedule takes
                        // it at the window's start, so without this you could start
                        // a test on borrowed time.
                        <span
                          className="text-content-muted"
                          title={
                            device.nextBooking.mine
                              ? t('bookings.mine')
                              : t('control.willBeReleased', {
                                  time: formatTime(device.nextBooking.startsAt),
                                  name: device.nextBooking.userEmail,
                                })
                          }
                        >
                          <span className="text-ok-content">{t('devices.free')}</span>
                          <span className="text-warn-content ml-1">
                            ·{' '}
                            {t('devices.freeUntil', {
                              time: formatTime(device.nextBooking.startsAt),
                            })}
                          </span>
                        </span>
                      ) : hardwareKeeper && device.status === 'offline' ? (
                        // Last option for offline: retire a permanently detached
                        // phone (after the booking info, so it doesn't cover it).
                        <button
                          type="button"
                          onClick={() => revokeDevice(device)}
                          disabled={revoking === device.serial}
                          className="text-xs text-danger-content hover:underline disabled:opacity-50"
                          title={t('devices.retireHint')}
                        >
                          {revoking === device.serial
                            ? t('common.loading')
                            : t('devices.retire')}
                        </button>
                      ) : (
                        available ? <span className="text-ok-content">{t('devices.available')}</span> : t('common.none')
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Forced release — a lightweight app dialog instead of the native confirm.
          Focus lands on "Cancel", since the action interrupts someone's work. */}
      {releaseFor && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="wymus-zwolnienie-opis"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setReleaseFor(null)}
          onKeyDown={(e) => { if (e.key === 'Escape') setReleaseFor(null); }}
        >
          <div
            className="bg-surface rounded-xl shadow-xl border border-border-subtle w-full max-w-sm p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <p id="wymus-zwolnienie-opis" className="text-sm text-content leading-snug">
              {t('devices.forceReleaseConfirm', {
                serial: releaseFor.serial,
                name: releaseFor.usedBy?.userName ?? '',
              })}
            </p>
            <div className="flex justify-end gap-2 mt-4">
              <button
                autoFocus
                onClick={() => setReleaseFor(null)}
                className="px-3 py-1.5 rounded-lg text-sm font-medium border border-border-strong text-content hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => doRelease(releaseFor)}
                className="px-3 py-1.5 rounded-lg text-sm font-medium bg-brand-red hover:bg-brand-red-dark text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red focus-visible:ring-offset-2"
              >
                {t('devices.forceRelease')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Device retirement — the same lightweight dialog as for release. */}
      {revokeFor && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="wycofanie-opis"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setRevokeFor(null)}
          onKeyDown={(e) => { if (e.key === 'Escape') setRevokeFor(null); }}
        >
          <div
            className="bg-surface rounded-xl shadow-xl border border-border-subtle w-full max-w-sm p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <p id="wycofanie-opis" className="text-sm text-content leading-snug">
              {t('devices.retireConfirm', { serial: revokeFor.serial })}
            </p>
            <div className="flex justify-end gap-2 mt-4">
              <button
                autoFocus
                onClick={() => setRevokeFor(null)}
                className="px-3 py-1.5 rounded-lg text-sm font-medium border border-border-strong text-content hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => doWithdraw(revokeFor)}
                className="px-3 py-1.5 rounded-lg text-sm font-medium bg-brand-red hover:bg-brand-red-dark text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-red focus-visible:ring-offset-2"
              >
                {t('devices.retire')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
