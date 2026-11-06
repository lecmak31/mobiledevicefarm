import { useState, useEffect } from 'react';
import { feedbackApi, type FeedbackEntry } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';

/**
 * Session feedback.
 *
 * Ratings and comments left by testers when releasing a device, so it's clear what
 * to improve in future versions. The "reviewed" status lets you check off what's
 * already been taken into account.
 */
export default function Feedback() {
  const t = useT();
  const [entries, setEntries] = useState<FeedbackEntry[]>([]);
  const [summary, setSummary] = useState<{ total: number; avgRating: number | null; low: number; new: number } | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState({ email: '', serial: '', rating: '', status: '', from: '', to: '' });

  useEffect(() => {
    feedbackApi.summary().then(setSummary).catch(() => undefined);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function activeFilters(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(filters).filter(([, v]) => v.trim() !== '')
    ) as Record<string, string>;
  }

  async function load(before?: number) {
    setLoading(true);
    setError(null);
    try {
      const params = activeFilters();
      if (before) params.before = String(before);
      const data = await feedbackApi.list(params);
      setEntries((p) => (before ? [...p, ...data.entries] : data.entries));
      setNextBefore(data.nextBefore);
    } catch (err: any) {
      setError(err?.message ?? t('feedback.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function toggleStatus(w: FeedbackEntry) {
    const next = w.status === 'reviewed' ? 'new' : 'reviewed';
    try {
      await feedbackApi.setStatus(w.id, next);
      setEntries((list) =>
        list.map((e) => (e.id === w.id ? { ...e, status: next, reviewedAt: next === 'reviewed' ? new Date().toISOString() : null } : e))
      );
      feedbackApi.summary().then(setSummary).catch(() => undefined);
    } catch {
      // silent — reloading the list will show the truth
    }
  }

  const fmt = (ts: string) =>
    new Date(ts).toLocaleString(undefined, {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });

  const stars = (r: number | null) =>
    r == null ? <span className="text-content-faint">{t('common.none')}</span> : (
      <span className="text-amber-400" aria-label={t('feedback.stars', { n: r })}>
        {'★'.repeat(r)}<span className="text-content-faint">{'☆'.repeat(5 - r)}</span>
      </span>
    );

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-content">{t('feedback.title')}</h1>
        <p className="text-sm text-content-muted mt-1">{t('feedback.subtitle')}</p>
      </div>

      {summary && (
        <div className="flex flex-wrap gap-4 text-sm bg-surface rounded-lg shadow p-4">
          <span className="text-content-muted">{t('feedback.summaryTotal', { n: summary.total })}</span>
          <span className="text-content-muted">
            {t('feedback.summaryAvg', { avg: summary.avgRating != null ? summary.avgRating.toFixed(1) : '—' })}
          </span>
          {summary.low > 0 && <span className="text-danger-content">{t('feedback.summaryLow', { n: summary.low })}</span>}
          {summary.new > 0 && <span className="text-warn-content">{t('feedback.summaryNew', { n: summary.new })}</span>}
        </div>
      )}

      <form
        onSubmit={(e) => { e.preventDefault(); void load(); }}
        className="bg-surface rounded-lg shadow p-4 grid grid-cols-2 md:grid-cols-6 gap-2"
      >
        <input aria-label={t('feedback.filterUser')} placeholder={t('feedback.filterUser')}
          value={filters.email} onChange={(e) => setFilters({ ...filters, email: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm" />
        <input aria-label={t('feedback.filterDevice')} placeholder={t('feedback.filterDevice')}
          value={filters.serial} onChange={(e) => setFilters({ ...filters, serial: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm" />
        <select aria-label={t('feedback.filterRating')} value={filters.rating}
          onChange={(e) => setFilters({ ...filters, rating: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm">
          <option value="">{t('feedback.anyRating')}</option>
          {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{'★'.repeat(n)}</option>)}
        </select>
        <select aria-label={t('feedback.filterStatus')} value={filters.status}
          onChange={(e) => setFilters({ ...filters, status: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm">
          <option value="">{t('feedback.anyStatus')}</option>
          <option value="new">{t('feedback.statusNew')}</option>
          <option value="reviewed">{t('feedback.statusReviewed')}</option>
        </select>
        <input type="date" aria-label={t('audit.filterFrom')} value={filters.from}
          onChange={(e) => setFilters({ ...filters, from: e.target.value })}
          className="px-2 py-1.5 border border-border-strong rounded text-sm" />
        <div className="flex gap-2">
          <input type="date" aria-label={t('audit.filterTo')} value={filters.to}
            onChange={(e) => setFilters({ ...filters, to: e.target.value })}
            className="flex-1 px-2 py-1.5 border border-border-strong rounded text-sm" />
          <button type="submit" className="bg-brand-navy text-white px-3 py-1.5 rounded text-sm font-medium whitespace-nowrap">
            {t('audit.search')}
          </button>
        </div>
      </form>

      {error && (
        <div className="text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">{error}</div>
      )}

      <div className="bg-surface rounded-lg shadow overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-surface-raised text-left text-xs uppercase text-content-muted">
            <tr>
              <th className="px-4 py-2">{t('feedback.colWhen')}</th>
              <th className="px-4 py-2">{t('feedback.colWho')}</th>
              <th className="px-4 py-2">{t('feedback.colDevice')}</th>
              <th className="px-4 py-2">{t('feedback.colRating')}</th>
              <th className="px-4 py-2">{t('feedback.colComment')}</th>
              <th className="px-4 py-2">{t('feedback.colStatus')}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((w) => (
              <tr key={w.id} className="border-t border-border-subtle align-top">
                <td className="px-4 py-2 text-content-muted whitespace-nowrap">{fmt(w.createdAt)}</td>
                <td className="px-4 py-2 text-content" title={w.userEmail ?? undefined}>{w.userName ?? w.userEmail ?? '—'}</td>
                <td className="px-4 py-2">
                  {w.deviceName && w.deviceName !== w.deviceSerial ? (
                    <div>
                      <div className="text-content">{w.deviceName}</div>
                      <div className="font-mono text-[11px] text-content-faint">{w.deviceSerial}</div>
                    </div>
                  ) : (
                    <span className="font-mono text-xs text-content-muted">{w.deviceSerial ?? '—'}</span>
                  )}
                </td>
                <td className="px-4 py-2 whitespace-nowrap">{stars(w.rating)}</td>
                <td className="px-4 py-2 text-xs text-content-muted break-words max-w-md">{w.comment ?? ''}</td>
                <td className="px-4 py-2 whitespace-nowrap">
                  <button
                    onClick={() => toggleStatus(w)}
                    className={`text-xs rounded-full px-2 py-0.5 ${
                      w.status === 'reviewed'
                        ? 'bg-ok-surface text-ok-content'
                        : 'bg-warn-surface text-warn-content'
                    }`}
                    title={w.status === 'reviewed' ? t('feedback.markNew') : t('feedback.markReviewed')}
                  >
                    {w.status === 'reviewed' ? t('feedback.statusReviewed') : t('feedback.statusNew')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && entries.length === 0 && <div className="p-4 text-sm text-content-muted">{t('feedback.empty')}</div>}
        {loading && <div className="p-4 text-sm text-content-muted">{t('common.loading')}</div>}
      </div>

      {nextBefore && (
        <div className="flex justify-center">
          <RowAction onClick={() => void load(nextBefore)} disabled={loading}>{t('audit.more')}</RowAction>
        </div>
      )}
    </div>
  );
}
