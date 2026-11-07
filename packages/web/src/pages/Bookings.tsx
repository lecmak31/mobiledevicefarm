import { useState, useEffect } from 'react';
import ConfirmDialog from '../components/ui/ConfirmDialog.js';
import { bookingApi, deviceApi, type Booking } from '../lib/api.js';
import { roleHasPermission } from '@mdf/shared';
import { useAuth } from '../lib/auth-context.js';
import { useT } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';
import type { TranslationKey } from '../lib/i18n/index.js';
import BookingCalendar from '../components/booking/BookingCalendar.js';

const STATUS_LABEL: Record<string, TranslationKey> = {
  scheduled: 'bookings.statusScheduled',
  active: 'bookings.statusActive',
  completed: 'bookings.statusCompleted',
  cancelled: 'bookings.statusCancelled',
  expired: 'bookings.statusExpired',
};

const STATUS_STYLE: Record<string, string> = {
  scheduled: 'bg-info-surface text-info-content',
  active: 'bg-ok-surface text-ok-content',
  completed: 'bg-surface-raised text-content-muted',
  cancelled: 'bg-surface-raised text-content-muted line-through',
  expired: 'bg-warn-surface text-warn-content',
};

function todayStart(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * Monday of the week the given date falls in. getDay() returns 0 for Sunday, so we
 * treat it as the seventh day, not the zeroth.
 */
function startOfWeek(day: Date): Date {
  const d = new Date(day);
  const weekday = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - weekday);
  d.setHours(0, 0, 0, 0);
  return d;
}

function shiftDay(day: Date, delta: number): Date {
  const d = new Date(day);
  d.setDate(d.getDate() + delta);
  return d;
}

/** Rounds up to the next full hour and returns the input[datetime-local] format. */
function defaultStart(): string {
  const d = new Date(Date.now() + 3_600_000);
  d.setMinutes(0, 0, 0);
  return toLocalInput(d);
}

function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

/**
 * Device bookings.
 *
 * A booking guarantees access within a time window: nobody else can take the
 * device then, and if someone was holding it ad hoc, it's taken from them.
 */
export default function Bookings() {
  const { user } = useAuth();
  const t = useT();
  // Booking needs the same permission as taking a phone over (server: device:control);
  // a viewer got the whole form and only learned that on submit.
  const canBook = roleHasPermission((user?.role ?? 'viewer') as never, 'device:control');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [devices, setDevices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [onlyMine, setOnlyMine] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [serial, setSerial] = useState('');
  const [startsAt, setStartsAt] = useState(defaultStart);
  const [endsAt, setEndsAt] = useState(() =>
    toLocalInput(new Date(Date.now() + 2 * 3_600_000))
  );
  const [note, setNote] = useState('');
  const [pattern, setPattern] = useState<'none' | 'daily' | 'weekdays' | 'weekly'>('none');
  const [until, setUntil] = useState(() => {
    const d = new Date(Date.now() + 7 * 24 * 3_600_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [notice, setNotice] = useState<string | null>(null);
  /** Series / booking awaiting cancellation confirmation (null = closed). */
  const [seriesToRevoke, setSeriesToRevoke] = useState<string | null>(null);
  const [bookingToRevoke, setBookingToRevoke] = useState<Booking | null>(null);

  // Calendar is the default view: "which device is free at 2pm" is asked more
  // often than "what bookings do I have".
  const [view, setView] = useState<'day' | 'week' | 'list'>('day');
  const [day, setDay] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  });

  useEffect(() => {
    loadAll();
  }, [onlyMine, view, day]);

  async function loadAll() {
    try {
      // In the calendar we fetch the range window and always everyone — a grid
      // without others' bookings would show devices as free.
      const rangeStart = view === 'week' ? startOfWeek(day) : day;
      const rangeEnd = shiftDay(rangeStart, view === 'week' ? 7 : 1);
      const [b, d] = await Promise.all([
        bookingApi.list(
          view === 'list'
            ? onlyMine
              ? { mine: true }
              : undefined
            : { from: rangeStart.toISOString(), to: rangeEnd.toISOString() }
        ),
        deviceApi.list(),
      ]);
      setBookings(b.bookings);
      setDevices(d.devices);
      if (!serial && d.devices.length) setSerial(d.devices[0].serial);
    } catch {
      setError(t('bookings.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (pattern === 'none') {
        await bookingApi.create(
          serial,
          new Date(startsAt).toISOString(),
          new Date(endsAt).toISOString(),
          note.trim() || undefined
        );
      } else {
        // The series end is a whole day, not a moment — otherwise the last
        // occurrence would fall outside the range when it starts later than midnight.
        const untilEnd = new Date(`${until}T23:59:59`);
        const result = await bookingApi.createSeries(
          serial,
          new Date(startsAt).toISOString(),
          new Date(endsAt).toISOString(),
          untilEnd.toISOString(),
          pattern,
          note.trim() || undefined
        );
        setNotice(
          [
            t('series.created', { count: result.created }),
            result.skipped.length
              ? t('series.skipped', { count: result.skipped.length })
              : null,
          ]
            .filter(Boolean)
            .join(' ')
        );
      }
      setNote('');
      await loadAll();
    } catch (err: any) {
      setError(err?.message ?? t('bookings.createFailed'));
    } finally {
      setSaving(false);
    }
  }

  /**
   * Clicking an empty calendar slot fills the form instead of booking immediately:
   * an accidental click shouldn't take a device, and the user usually wants to
   * adjust the length or add a note.
   */
  function handleSlotClick(clickedSerial: string, startsFrom: Date) {
    setSerial(clickedSerial);
    setStartsAt(toLocalInput(startsFrom));
    setEndsAt(toLocalInput(new Date(startsFrom.getTime() + 3_600_000)));
  }

  function handleCancelSeries(seriesId: string) {
    setSeriesToRevoke(seriesId);
  }
  async function doCancelSeries() {
    const seriesId = seriesToRevoke;
    if (!seriesId) return;
    setSeriesToRevoke(null);
    try {
      const { cancelled } = await bookingApi.cancelSeries(seriesId);
      setNotice(t('series.cancelledCount', { count: cancelled }));
      await loadAll();
    } catch {
      setError(t('bookings.cancelFailed'));
    }
  }

  function handleCancel(b: Booking) {
    setBookingToRevoke(b);
  }
  async function doCancel() {
    const b = bookingToRevoke;
    if (!b) return;
    setBookingToRevoke(null);
    try {
      await bookingApi.cancel(b.id);
      await loadAll();
    } catch {
      setError(t('bookings.cancelFailed'));
    }
  }

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <ConfirmDialog
        open={seriesToRevoke != null}
        title={t('series.cancelSeries')}
        confirmLabel={t('series.cancelSeries')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doCancelSeries}
        onCancel={() => setSeriesToRevoke(null)}
      >
        {t('series.confirmCancelSeries')}
      </ConfirmDialog>
      <ConfirmDialog
        open={bookingToRevoke != null}
        title={t('bookings.cancel')}
        confirmLabel={t('common.confirm')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={doCancel}
        onCancel={() => setBookingToRevoke(null)}
      >
        {bookingToRevoke && t('bookings.confirmCancel', { serial: bookingToRevoke.serial })}
      </ConfirmDialog>
      <div>
        <h1 className="text-2xl font-bold text-content">{t('bookings.title')}</h1>
        <p className="text-sm text-content-muted mt-1">{t('bookings.subtitle')}</p>
      </div>

      {!canBook ? (
        <p className="rounded-lg border border-border-subtle bg-surface p-4 text-sm text-content-muted">
          {t('bookings.viewOnly', { role: user?.role ?? '' })}
        </p>
      ) : (
      <form onSubmit={handleCreate} className="bg-surface rounded-lg shadow p-4">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label htmlFor="booking-1" className="block text-xs font-medium text-content mb-1">
              {t('bookings.device')}
            </label>
            <select
              id="booking-1"
              value={serial}
              onChange={(e) => setSerial(e.target.value)}
              className="w-full border border-border-strong rounded px-2 py-2 text-sm"
            >
              {devices.map((d) => (
                <option key={d.serial} value={d.serial}>
                  {d.model ?? d.serial} ({d.serial})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="booking-2" className="block text-xs font-medium text-content mb-1">
              {t('bookings.from')}
            </label>
            <input
              id="booking-2"
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              className="w-full border border-border-strong rounded px-2 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="booking-3" className="block text-xs font-medium text-content mb-1">
              {t('bookings.to')}
            </label>
            <input
              id="booking-3"
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
              className="w-full border border-border-strong rounded px-2 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-content mb-1">
              {t('bookings.note')} ({t('common.optional')})
            </label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('bookings.notePlaceholder')}
              className="w-full border border-border-strong rounded px-2 py-2 text-sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 mt-3">
          <div>
            <label htmlFor="booking-4" className="block text-xs font-medium text-content mb-1">
              {t('series.repeat')}
            </label>
            <select
              id="booking-4"
              value={pattern}
              onChange={(e) => setPattern(e.target.value as typeof pattern)}
              className="w-full border border-border-strong rounded px-2 py-2 text-sm"
            >
              <option value="none">{t('series.none')}</option>
              <option value="daily">{t('series.daily')}</option>
              <option value="weekdays">{t('series.weekdays')}</option>
              <option value="weekly">{t('series.weekly')}</option>
            </select>
          </div>

          {/* The end date only makes sense with repetition on — showing it always
              would suggest a one-off booking also runs until some day. */}
          {pattern !== 'none' && (
            <div>
              <label htmlFor="booking-5" className="block text-xs font-medium text-content mb-1">
                {t('series.until')}
              </label>
              <input
              id="booking-5"
                type="date"
                value={until}
                onChange={(e) => setUntil(e.target.value)}
                className="w-full border border-border-strong rounded px-2 py-2 text-sm"
              />
              <p className="text-[10px] text-content-faint mt-1">
                {t('series.maxNote', { max: 60 })}
              </p>
            </div>
          )}
        </div>

        {notice && (
          <div className="mt-3 text-sm text-info-content bg-info-surface border border-info-border rounded px-3 py-2">
            {notice}
          </div>
        )}

        {error && (
          <div className="mt-3 text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={saving || !serial}
          className="mt-3 bg-brand-navy text-white px-4 py-2 rounded text-sm disabled:opacity-50"
        >
          {saving ? t('common.saving') : t('bookings.create')}
        </button>
      </form>
      )}

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1">
          {([
            ['day', 'calendar.dayView'],
            ['week', 'calendar.weekView'],
            ['list', 'calendar.listView'],
          ] as const).map(([v, labelKey]) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`text-xs px-3 py-1.5 rounded border ${
                view === v
                  ? 'bg-brand-navy text-white border-brand-navy'
                  : 'border-border-strong text-content-muted hover:text-content'
              }`}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>

        {view !== 'list' ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDay(shiftDay(day, view === 'week' ? -7 : -1))}
              title={t(view === 'week' ? 'calendar.prevWeek' : 'calendar.prevDay')}
              className="text-xs px-2 py-1.5 rounded border border-border-strong text-content-muted hover:text-content"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={() => setDay(todayStart())}
              className="text-xs px-3 py-1.5 rounded border border-border-strong text-content-muted hover:text-content"
            >
              {t(view === 'week' ? 'calendar.thisWeek' : 'calendar.today')}
            </button>
            <button
              type="button"
              onClick={() => setDay(shiftDay(day, view === 'week' ? 7 : 1))}
              title={t(view === 'week' ? 'calendar.nextWeek' : 'calendar.nextDay')}
              className="text-xs px-2 py-1.5 rounded border border-border-strong text-content-muted hover:text-content"
            >
              ›
            </button>
            <span className="text-sm text-content ml-1">
              {view === 'week'
                ? t('calendar.weekRange', {
                    from: startOfWeek(day).toLocaleDateString(undefined, {
                      day: '2-digit',
                      month: 'short',
                    }),
                    to: shiftDay(startOfWeek(day), 6).toLocaleDateString(undefined, {
                      day: '2-digit',
                      month: 'short',
                    }),
                  })
                : day.toLocaleDateString(undefined, {
                    weekday: 'short',
                    day: '2-digit',
                    month: 'long',
                  })}
            </span>
          </div>
        ) : (
          <label className="flex items-center gap-2 text-sm text-content">
            <input
              type="checkbox"
              checked={onlyMine}
              onChange={(e) => setOnlyMine(e.target.checked)}
            />
            {t('bookings.onlyMine')}
          </label>
        )}
      </div>

      <div className="bg-surface rounded-lg shadow overflow-hidden">
        {loading ? (
          <div className="p-4 text-sm text-content-muted">{t('common.loading')}</div>
        ) : view !== 'list' ? (
          <div className="p-4">
            <BookingCalendar
              devices={devices.map((d) => ({
                serial: d.serial,
                model: d.model,
                // The custom name sits in the device metadata — the calendar should
                // show it, since that's how people recognize the phone.
                customName: (d.metadata?.customName as string | undefined) ?? null,
              }))}
              bookings={bookings}
              rangeStart={view === 'week' ? startOfWeek(day) : day}
              days={view === 'week' ? 7 : 1}
              currentUserId={user?.id}
              onSlotClick={handleSlotClick}
              /*
                The form and calendar show the same thing: the selection on the
                axis is a view of the "from" and "to" fields, and dragging on the
                axis sets them. Without this a person picks a time in two places at
                once and has to keep them in sync by hand.
              */
              selection={
                serial && startsAt && endsAt
                  ? { serial, start: new Date(startsAt), end: new Date(endsAt) }
                  : null
              }
              onSelectionChange={(selectedSerial, start, end) => {
                setSerial(selectedSerial);
                setStartsAt(toLocalInput(start));
                setEndsAt(toLocalInput(end));
              }}
            />
          </div>
        ) : bookings.length === 0 ? (
          <div className="p-4 text-sm text-content-muted">{t('bookings.empty')}</div>
        ) : (
            <table className="w-full text-sm">
              <thead className="bg-surface-raised text-left text-xs uppercase text-content-muted">
                <tr>
                  <th className="px-4 py-2">{t('bookings.device')}</th>
                  <th className="px-4 py-2">{t('bookings.from')}</th>
                  <th className="px-4 py-2">{t('bookings.to')}</th>
                  <th className="px-4 py-2">{t('bookings.who')}</th>
                  <th className="px-4 py-2">{t('bookings.note')}</th>
                  <th className="px-4 py-2">{t('devices.colStatus')}</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {bookings.map((b) => {
                  const canCancel =
                    (b.status === 'scheduled' || b.status === 'active') &&
                    (b.userId === user?.id ||
                      user?.role === 'admin' ||
                      user?.role === 'super-admin');
                  const statusKey = STATUS_LABEL[b.status];
                  return (
                    <tr key={b.id} className="border-t border-border-subtle">
                      <td className="px-4 py-2">{b.model ?? b.serial}</td>
                      <td className="px-4 py-2">{fmt(b.startsAt)}</td>
                      <td className="px-4 py-2">{fmt(b.endsAt)}</td>
                      <td className="px-4 py-2">{b.userName || b.userEmail}</td>
                      <td className="px-4 py-2 text-content-muted">
                        {b.note ?? t('common.none')}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={`px-2 py-0.5 rounded text-xs ${
                            STATUS_STYLE[b.status] ?? 'bg-surface-raised'
                          }`}
                        >
                          {statusKey ? t(statusKey) : b.status}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right">
                        {canCancel && (
                          <span className="flex gap-2 justify-end">
                            <RowAction tone="danger" onClick={() => handleCancel(b)}>
                              {t('bookings.cancel')}
                            </RowAction>
                            {b.seriesId && (
                              <RowAction
                                tone="danger"
                                onClick={() => handleCancelSeries(b.seriesId!)}
                                title={t('series.partOfSeries')}
                              >
                                {t('series.cancelSeries')}
                              </RowAction>
                            )}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
