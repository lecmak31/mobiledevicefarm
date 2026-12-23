import { useState, useEffect, useMemo } from 'react';
import { artifactApi, getToken, type SessionArtifact } from '../lib/api.js';
import { useI18n } from '../lib/i18n/index.js';
import RowAction from '../components/ui/RowAction.js';

/**
 * Session artifacts — logs and action journals collected while working with a device.
 *
 * The flat list grew faster than anything could be found in it, so the screen
 * groups (by session by default: one phone usage = one set of files) and filters.
 * Grouping and filtering happen in the browser — the volume is small and the server
 * needs no parameters.
 *
 * Download goes through a manual fetch, not `<a href>`: the request needs an
 * Authorization header the browser won't add on its own.
 */

type Grouping = 'session' | 'user' | 'flat';

/** A crash record from the `crash` artifact (NDJSON). Android: type/process/summary/detail; iOS: type/name/detail. */
interface CrashRecord {
  time?: string;
  type?: string;
  process?: string;
  name?: string;
  summary?: string;
  detail?: string;
}

export default function Artifacts() {
  const { t, language } = useI18n();
  const [artifacts, setArtifacts] = useState<SessionArtifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ serial: string; records: CrashRecord[] } | null>(null);

  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('all');
  const [person, setPerson] = useState('all');
  const [grouping, setGrouping] = useState<Grouping>('session');

  useEffect(() => {
    artifactApi
      .list()
      .then((d) => setArtifacts(d.artifacts))
      .catch(() => setError(t('artifacts.loadFailed')))
      .finally(() => setLoading(false));
  }, []);

  async function handleDownload(artifact: SessionArtifact) {
    setDownloading(artifact.id);
    setError(null);
    try {
      const token = getToken();
      const res = await fetch(artifactApi.downloadUrl(artifact.id), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });

      if (res.status === 410) {
        // The database entry outlives the file when the provider was reinstalled
        // or its retention kicked in.
        setError(t('artifacts.gone'));
        return;
      }
      if (!res.ok) throw new Error();

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      // Action journals and crashes download uncompressed (NDJSON), logcat gzipped.
      const extension = artifact.kind === 'actions' || artifact.kind === 'crash' ? 'jsonl' : 'log.gz';
      link.download = `${artifact.kind}-${artifact.serial}.${extension}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setError(t('artifacts.loadFailed'));
    } finally {
      setDownloading(null);
    }
  }

  // Crash preview: the `crash` artifact is NDJSON (uncompressed), so we read it as
  // text and parse it line by line — with the same auth as downloading.
  async function openPreview(artifact: SessionArtifact) {
    setDownloading(artifact.id);
    setError(null);
    try {
      const token = getToken();
      const res = await fetch(artifactApi.downloadUrl(artifact.id), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.status === 410) { setError(t('artifacts.gone')); return; }
      if (!res.ok) throw new Error();
      const text = await res.text();
      const records = text
        .split('\n')
        .filter(Boolean)
        .map((l) => { try { return JSON.parse(l) as CrashRecord; } catch { return null; } })
        .filter((x): x is CrashRecord => x !== null);
      setPreview({ serial: artifact.serial, records });
    } catch {
      setError(t('artifacts.loadFailed'));
    } finally {
      setDownloading(null);
    }
  }

  const fmtSize = (bytes: number) =>
    bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.round(bytes / 1024)} KB`;

  const fmtTime = (iso?: string) =>
    iso
      ? new Date(iso).toLocaleString(undefined, {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      : t('common.none');

  const personName = (a: SessionArtifact) =>
    a.userName || a.userEmail || t('artifacts.unknownUser');

  // People and kinds for the dropdown filters — straight from the data. We show
  // the person filter only when there's actually a choice (an admin sees many; a
  // regular user sees only themselves, so the filter would be empty).
  const people = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of artifacts) if (a.userEmail) m.set(a.userEmail, personName(a));
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [artifacts]);

  const kinds = useMemo(
    () => [...new Set(artifacts.map((a) => a.kind))].sort(),
    [artifacts]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return artifacts.filter((a) => {
      if (kind !== 'all' && a.kind !== kind) return false;
      if (person !== 'all' && a.userEmail !== person) return false;
      if (q) {
        const stog = `${a.serial} ${a.deviceName ?? ''} ${a.userName ?? ''} ${a.userEmail ?? ''}`.toLowerCase();
        if (!stog.includes(q)) return false;
      }
      return true;
    });
  }, [artifacts, search, kind, person]);

  // Groups to display. Each: key, header (or null when "no groups"), and positions.
  // Group order: newest artifact first.
  const groups = useMemo(() => {
    if (grouping === 'flat') {
      return [{ key: 'all', header: null as null | GroupHeader, positions: filtered }];
    }
    const map = new Map<string, SessionArtifact[]>();
    for (const a of filtered) {
      const key = grouping === 'session' ? a.sessionId : a.userEmail || '?';
      (map.get(key) ?? map.set(key, []).get(key)!).push(a);
    }
    return [...map.entries()]
      .map(([key, positions]) => ({
        key,
        header:
          grouping === 'session'
            ? {
                // Phone name on top, serial beside it (skipped when the name is
                // the serial anyway — no custom name or model).
                title:
                  positions[0].deviceName && positions[0].deviceName !== positions[0].serial
                    ? `${positions[0].deviceName} · ${positions[0].serial}`
                    : positions[0].serial,
                sub: `${personName(positions[0])} · ${fmtTime(
                  positions[0].sessionStartedAt ?? positions[0].createdAt
                )}`,
              }
            : { title: personName(positions[0]), sub: positions[0].userEmail ?? '' },
        positions,
      }))
      .sort(
        (a, b) =>
          latest(b.positions) - latest(a.positions)
      );
  }, [filtered, grouping]);

  const showSerial = grouping !== 'session';

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-content">{t('artifacts.title')}</h1>
        <p className="text-sm text-content-muted mt-1">{t('artifacts.subtitle')}</p>
      </div>

      {error && (
        <div className="text-sm text-danger-content bg-danger-surface border border-danger-border rounded px-3 py-2">
          {error}
        </div>
      )}

      {!loading && artifacts.length > 0 && (
        <div className="flex flex-wrap items-end gap-3">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('artifacts.search')}
            className="flex-1 min-w-48 border border-border-strong rounded px-3 py-1.5 text-sm"
          />
          <label className="text-xs text-content-muted">
            <span className="block mb-1">{t('artifacts.filterKind')}</span>
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className="border border-border-strong rounded px-2 py-1.5 text-sm text-content"
            >
              <option value="all">{t('artifacts.all')}</option>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          {people.length > 1 && (
            <label className="text-xs text-content-muted">
              <span className="block mb-1">{t('artifacts.filterUser')}</span>
              <select
                value={person}
                onChange={(e) => setPerson(e.target.value)}
                className="border border-border-strong rounded px-2 py-1.5 text-sm text-content"
              >
                <option value="all">{t('artifacts.all')}</option>
                {people.map(([mail, name]) => (
                  <option key={mail} value={mail}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="text-xs text-content-muted">
            <span className="block mb-1">{t('artifacts.groupBy')}</span>
            <select
              value={grouping}
              onChange={(e) => setGrouping(e.target.value as Grouping)}
              className="border border-border-strong rounded px-2 py-1.5 text-sm text-content"
            >
              <option value="session">{t('artifacts.groupSession')}</option>
              <option value="user">{t('artifacts.groupUser')}</option>
              <option value="flat">{t('artifacts.groupFlat')}</option>
            </select>
          </label>
        </div>
      )}

      {loading ? (
        <div className="bg-surface rounded-lg shadow p-4 text-sm text-content-muted">
          {t('common.loading')}
        </div>
      ) : artifacts.length === 0 ? (
        <div className="bg-surface rounded-lg shadow p-4 text-sm text-content-muted">
          {t('artifacts.empty')}
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-surface rounded-lg shadow p-4 text-sm text-content-muted">
          {t('artifacts.noMatch')}
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g.key} className="bg-surface rounded-lg shadow overflow-hidden">
              {g.header && (
                <div className="flex items-baseline justify-between gap-3 bg-surface-raised px-4 py-2 border-b border-border-subtle">
                  <div>
                    <span className="font-mono text-sm text-content">{g.header.title}</span>
                    {g.header.sub && (
                      <span className="text-xs text-content-muted ml-2">{g.header.sub}</span>
                    )}
                  </div>
                  <span className="text-xs text-content-muted">
                    {t('artifacts.groupSummary', {
                      count: g.positions.length,
                      size: fmtSize(g.positions.reduce((s, a) => s + a.sizeBytes, 0)),
                    })}
                  </span>
                </div>
              )}
              <table className="w-full text-sm">
                <tbody>
                  {g.positions.map((a) => (
                    <tr key={a.id} className="border-t border-border-subtle first:border-t-0">
                      {showSerial && (
                        <td className="px-4 py-2 text-xs">
                          {a.deviceName && a.deviceName !== a.serial && (
                            <span className="text-content">{a.deviceName} </span>
                          )}
                          <span className="font-mono text-content-muted">{a.serial}</span>
                        </td>
                      )}
                      <td className="px-4 py-2 text-content-muted">{a.kind}</td>
                      <td className="px-4 py-2 text-content-muted">{fmtSize(a.sizeBytes)}</td>
                      <td className="px-4 py-2 text-content-muted">
                        {a.lineCount?.toLocaleString(language) ?? t('common.none')}
                      </td>
                      <td className="px-4 py-2 text-content-muted">{fmtTime(a.createdAt)}</td>
                      <td className="px-4 py-2 text-right space-x-2">
                        {a.kind === 'crash' && (
                          <RowAction onClick={() => openPreview(a)} disabled={downloading === a.id}>
                            {t('artifacts.preview')}
                          </RowAction>
                        )}
                        <RowAction
                          onClick={() => handleDownload(a)}
                          disabled={downloading === a.id}
                        >
                          {downloading === a.id ? t('common.loading') : t('artifacts.download')}
                        </RowAction>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setPreview(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-surface rounded-xl shadow-xl max-w-2xl w-full max-h-[85vh] overflow-auto p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-medium text-content">
                {t('artifacts.crashViewer')} — <span className="font-mono text-content-muted">{preview.serial}</span>
              </h2>
              <button
                onClick={() => setPreview(null)}
                className="text-sm px-2 py-1 rounded bg-surface-raised text-content shrink-0"
              >
                {t('artifacts.close')}
              </button>
            </div>
            {preview.records.length === 0 ? (
              <p className="text-sm text-content-muted">{t('artifacts.crashEmpty')}</p>
            ) : (
              <ul className="space-y-2">
                {preview.records.map((r, i) => (
                  <li key={i} className="border border-border-subtle rounded-lg p-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-danger-surface text-danger-content">
                        {r.type ?? 'crash'}
                      </span>
                      <span className="text-xs font-medium text-content">{r.process || r.name || '—'}</span>
                      {r.time && <span className="text-[10px] text-content-faint">{r.time}</span>}
                    </div>
                    {r.summary && <p className="text-xs text-content mt-1 break-words">{r.summary}</p>}
                    {r.detail && (
                      <pre className="mt-1 text-[10px] leading-4 bg-term-bg text-term-muted p-2 rounded whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                        {r.detail}
                      </pre>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface GroupHeader {
  title: string;
  sub: string;
}

function latest(positions: SessionArtifact[]): number {
  return Math.max(...positions.map((a) => new Date(a.createdAt).getTime()));
}
