import { useState, useEffect, useMemo, Fragment } from 'react';
import { auditApi, type AuditEntry } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';
import {
  EVENT_LABELS,
  CONNECTION_STATES,
  isHttpRoute,
  isEscalation,
  formatDuration,
} from './audit-format.js';

/**
 * Usage log.
 *
 * Answers three questions: who used the farm, from which phone, and what they did
 * on it. The audience is an auditor, not the code's author — so raw event keys and
 * JSON dumps become human labels and sentences, and raw HTTP routes (one request
 * per keystroke when typing) are hidden behind a toggle by default. The database
 * record stays complete — we only hide at read time.
 *
 * Loading further batches goes by the last row's id, not a page number: the log
 * grows while you browse, and number-based paging would duplicate or drop entries.
 */

/** How many identical consecutive entries collapse into one counted row. */
const MIN_GROUP = 3;

type Group = { key: number; entriesList: AuditEntry[] };

export default function AuditLog() {
  const t = useT();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showTechnical, setShowTechnical] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const [filters, setFilters] = useState({ email: '', serial: '', action: '', from: '', to: '' });

  useEffect(() => {
    auditApi.actions().then((d) => setActions(d.actions)).catch(() => undefined);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function activeFilters(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(filters).filter(([, v]) => v.trim() !== '')
    ) as Record<string, string>;
  }

  async function load(before?: number, technical = showTechnical) {
    setLoading(true);
    setError(null);
    try {
      const params = activeFilters();
      if (before) params.before = String(before);
      // Semantic layer only by default; the toggle reveals raw routes.
      params.kind = technical ? 'all' : 'semantic';

      const data = await auditApi.list(params);
      setEntries((previous) => (before ? [...previous, ...data.entries] : data.entries));
      setNextBefore(data.nextBefore);
    } catch (err: any) {
      setError(err?.message ?? t('audit.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  function toggleTechnical() {
    const freshOne = !showTechnical;
    setShowTechnical(freshOne);
    setExpanded(new Set());
    void load(undefined, freshOne);
  }

  function toggleGroup(key: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // Consecutive identical entries (same person, event and device) are collapsed
  // into groups — those are what drown the important events, e.g. when someone
  // reads the clipboard a few times in a row, or (with technical ones) types a
  // password character by character.
  const groups = useMemo<Group[]>(() => {
    const result: Group[] = [];
    for (const w of entries) {
      const last = result[result.length - 1];
      const prev = last?.entriesList[last.entriesList.length - 1];
      if (
        prev &&
        prev.action === w.action &&
        prev.userEmail === w.userEmail &&
        prev.resourceId === w.resourceId
      ) {
        last.entriesList.push(w);
      } else {
        result.push({ key: w.id, entriesList: [w] });
      }
    }
    return result;
  }, [entries]);

  const fmtFull = (ts: string) =>
    new Date(ts).toLocaleString(undefined, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

  const fmtTime = (ts: string) =>
    new Date(ts).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

  /** Human event label — with a fallback to the raw key. */
  function eventLabel(entry: AuditEntry): string {
    if (isHttpRoute(entry.action)) return t('audit.ev.apiRequest');
    const key = EVENT_LABELS[entry.action];
    return key ? t(key) : entry.action;
  }

  function connectionState(v: unknown): string {
    const s = v == null ? '' : String(v);
    const key = CONNECTION_STATES[s];
    return key ? t(key) : s || '—';
  }

  const fileName = (p: unknown) => {
    const s = String(p);
    return s.split('/').filter(Boolean).pop() ?? s;
  };

  /**
   * Event details in one sentence — a renderer chosen by event kind, not a generic
   * `key: value` dump. Every access is defensive: old entries have a different
   * `details` shape.
   */
  function describeDetails(entry: AuditEntry): string {
    const d = (entry.details ?? {}) as Record<string, any>;
    const action = entry.action;

    if (isHttpRoute(action)) {
      if (d.responseTime == null && d.statusCode == null) return '';
      return t('audit.det.http', {
        ms: Math.round(Number(d.responseTime) || 0),
        status: d.statusCode ?? '—',
      });
    }

    if (action === 'device.control.release') {
      const parts: string[] = [];
      if (typeof d.durationSecs === 'number')
        parts.push(t('audit.det.release', { dur: formatDuration(d.durationSecs) }));
      const cleanup = d.cleanup;
      if (cleanup === 'skipped') {
        parts.push(t('audit.det.cleanupSkipped'));
      } else if (cleanup && typeof cleanup === 'object') {
        const un = Array.isArray(cleanup.uninstalled) ? cleanup.uninstalled : [];
        // Package names, not just the count — the audit asks "what was removed from the phone".
        if (un.length) parts.push(t('audit.det.uninstalledList', { list: un.join(', ') }));
        else parts.push(t('audit.det.uninstalled', { n: 0 }));
        const failed =
          typeof cleanup.failed === 'number'
            ? cleanup.failed
            : Array.isArray(cleanup.failed)
              ? cleanup.failed.length
              : 0;
        if (failed > 0) parts.push(t('audit.det.cleanupFailed', { n: failed }));
      }
      return parts.join(' · ');
    }

    if (action === 'device.connection') {
      return t('audit.det.connection', { from: connectionState(d.from), to: connectionState(d.to) });
    }

    if (action === 'device.shell') return String(d.command ?? '');
    if (action === 'device.file.pull') return fileName(d.path ?? d.file ?? d.name ?? '');
    if (action === 'device.record.download') return fileName(d.file ?? d.name ?? d.path ?? '');
    if (action === 'device.install' || action === 'device.app.uninstall')
      return String(d.package ?? d.pkg ?? '');

    // Fallback: more readable than raw JSON — without `sessionId`, numbers rounded.
    return Object.entries(d)
      .filter(([k, v]) => k !== 'sessionId' && v !== null && v !== undefined)
      .map(([k, v]) => {
        const w =
          typeof v === 'number'
            ? Number.isInteger(v)
              ? v
              : Math.round(v)
            : typeof v === 'object'
              ? JSON.stringify(v)
              : String(v);
        return `${k}: ${w}`;
      })
      .join(', ');
  }

  function cellPerson(entry: AuditEntry) {
    // Login name in the foreground (e.g. `xnuck`), address in the tooltip.
    const who = entry.userName ?? entry.userEmail;
    if (!who) return <span className="italic text-content-faint">{t('audit.system')}</span>;
    return (
      <span className="text-content" title={entry.userEmail ?? undefined}>
        {who}
      </span>
    );
  }

  function cellEvent(entry: AuditEntry) {
    return (
      <span className="text-content" title={entry.action}>
        {eventLabel(entry)}
      </span>
    );
  }

  function cellObject(entry: AuditEntry) {
    const hasName = entry.deviceName && entry.deviceName !== entry.resourceId;
    if (hasName) {
      return (
        <div>
          <div className="text-content">{entry.deviceName}</div>
          <div className="font-mono text-[11px] text-content-faint">{entry.resourceId}</div>
        </div>
      );
    }
    return <span className="font-mono text-xs text-content-muted">{entry.resourceId ?? '—'}</span>;
  }

  function renderRow(entry: AuditEntry, nested = false) {
    const escalation = isEscalation(entry.action);
    return (
      <tr
        key={entry.id}
        className={[
          'border-t border-border-subtle align-top',
          escalation ? 'border-l-2 border-l-amber-400' : '',
          nested ? 'bg-surface-raised/40' : '',
        ].join(' ')}
      >
        <td className="px-4 py-2 text-content-muted whitespace-nowrap">{fmtFull(entry.timestamp)}</td>
        <td className="px-4 py-2" title={entry.ipAddress ?? undefined}>
          {cellPerson(entry)}
        </td>
        <td className="px-4 py-2 text-sm">{cellEvent(entry)}</td>
        <td className="px-4 py-2">{cellObject(entry)}</td>
        <td className="px-4 py-2 text-xs text-content-muted break-words">
          {describeDetails(entry)}
        </td>
      </tr>
    );
  }

  function renderGroup(g: Group) {
    if (g.entriesList.length < MIN_GROUP) return g.entriesList.map((w) => renderRow(w));

    const isExpanded = expanded.has(g.key);
    const newer = g.entriesList[0]; // list is descending — the first is the newest
    const older = g.entriesList[g.entriesList.length - 1];
    const count = g.entriesList.length;
    const escalation = isEscalation(newer.action);

    return (
      <Fragment key={g.key}>
        <tr
          className={[
            'border-t border-border-subtle align-top',
            escalation ? 'border-l-2 border-l-amber-400' : '',
          ].join(' ')}
        >
          <td className="px-4 py-2 text-content-muted whitespace-nowrap">
            <div>{fmtFull(newer.timestamp)}</div>
            <div className="text-[11px] text-content-faint">
              {fmtTime(older.timestamp)}–{fmtTime(newer.timestamp)}
            </div>
          </td>
          <td className="px-4 py-2" title={newer.ipAddress ?? undefined}>
            {cellPerson(newer)}
          </td>
          <td className="px-4 py-2 text-sm">
            <span className="flex items-center gap-2" title={newer.action}>
              <span className="text-content">{eventLabel(newer)}</span>
              <span
                className="ml-1 rounded bg-surface-raised px-1.5 py-0.5 text-[11px] text-content-muted"
                title={t('audit.repeated', { count: count })}
              >
                ×{count}
              </span>
            </span>
          </td>
          <td className="px-4 py-2">{cellObject(newer)}</td>
          <td className="px-4 py-2 text-xs">
            <button
              type="button"
              onClick={() => toggleGroup(g.key)}
              className="text-info-content hover:underline"
            >
              {isExpanded ? t('audit.groupCollapse') : t('audit.groupExpand', { count: count })}
            </button>
          </td>
        </tr>
        {isExpanded && g.entriesList.map((w) => renderRow(w, true))}
      </Fragment>
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-content">{t('audit.title')}</h1>
        <p className="text-sm text-content-muted mt-1">{t('audit.subtitle')}</p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
        className="bg-surface rounded-lg shadow p-4 grid grid-cols-2 md:grid-cols-5 gap-2"
      >
        <input
          aria-label={t('audit.filterUser')}
          placeholder={t('audit.filterUser')}
          value={filters.email}
          onChange={(e) => setFilters({ ...filters, email: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm"
        />
        <input
          aria-label={t('audit.filterDevice')}
          placeholder={t('audit.filterDevice')}
          value={filters.serial}
          onChange={(e) => setFilters({ ...filters, serial: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm"
        />
        <select
          aria-label={t('audit.filterAction')}
          value={filters.action}
          onChange={(e) => setFilters({ ...filters, action: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm"
        >
          <option value="">{t('audit.allActions')}</option>
          {actions.map((a) => (
            <option key={a} value={a}>
              {EVENT_LABELS[a] ? t(EVENT_LABELS[a]) : a}
            </option>
          ))}
        </select>
        <input
          type="date"
          aria-label={t('audit.filterFrom')}
          value={filters.from}
          onChange={(e) => setFilters({ ...filters, from: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm"
        />
        <div className="flex gap-2">
          <input
            type="date"
            aria-label={t('audit.filterTo')}
            value={filters.to}
            onChange={(e) => setFilters({ ...filters, to: e.target.value })}
            className="flex-1 px-2 py-1.5 border border-border-strong rounded text-sm"
          />
          <button
            type="submit"
            className="bg-brand-navy text-white px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap"
          >
            {t('audit.search')}
          </button>
        </div>
      </form>

      <div className="flex items-center">
        <label className="flex items-center gap-2 text-xs text-content-muted cursor-pointer select-none">
          <input type="checkbox" checked={showTechnical} onChange={toggleTechnical} />
          {t('audit.showTechnical')}
        </label>
      </div>

      {error && (
        <div className="text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">
          {error}
        </div>
      )}

      <div className="bg-surface rounded-lg shadow overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-surface-raised text-left text-xs uppercase text-content-muted">
            <tr>
              <th className="px-4 py-2">{t('audit.colTime')}</th>
              <th className="px-4 py-2">{t('audit.colUser')}</th>
              <th className="px-4 py-2">{t('audit.colAction')}</th>
              <th className="px-4 py-2">{t('audit.colResource')}</th>
              <th className="px-4 py-2">{t('audit.colDetails')}</th>
            </tr>
          </thead>
          <tbody>{groups.map((g) => renderGroup(g))}</tbody>
        </table>

        {!loading && entries.length === 0 && (
          <div className="p-4 text-sm text-content-muted">{t('audit.empty')}</div>
        )}
        {loading && <div className="p-4 text-sm text-content-muted">{t('common.loading')}</div>}
      </div>

      {nextBefore && (
        <div className="flex justify-center">
          <RowAction onClick={() => void load(nextBefore)} disabled={loading}>
            {t('audit.more')}
          </RowAction>
        </div>
      )}
    </div>
  );
}
