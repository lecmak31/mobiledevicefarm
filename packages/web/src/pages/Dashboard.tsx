import { useState, useEffect, useMemo } from 'react';
import { analyticsApi, alertApi, type FarmAlert } from '../lib/api.js';
import { useT } from '../lib/i18n/index.js';
import { describeAlert } from '../lib/alert-text.js';
import { useAuth } from '../lib/auth-context.js';

interface LiveData {
  devices: { total: number; online: number; busy: number; offline: number };
  activeSessions: {
    sessionId: string;
    userName: string;
    userEmail: string;
    deviceModel: string | null;
    deviceSerial: string;
    durationSecs: number;
  }[];
}

interface SessionsData {
  period: { from: string; to: string };
  summary: {
    totalSessions: number;
    timedOutSessions: number;
    avgDurationSecs: number;
    medianDurationSecs: number;
    p90DurationSecs: number;
    totalDurationHours: number;
  };
  perDay: { date: string; count: number }[];
}

interface TopDevicesData {
  topDevices: {
    serial: string;
    model: string | null;
    osVersion: string | null;
    platform?: string | null;
    formFactor: 'tablet' | 'phone' | null;
    sessionCount: number;
    totalDurationHours: number;
  }[];
}

interface TopUsersData {
  topUsers: {
    name: string;
    email: string;
    sessionCount: number;
    totalDurationSecs: number;
    totalDurationHours: number;
  }[];
}

interface UtilizationData {
  totalDevices: number;
  busyNow: number;
  utilizationPercent: number;
  unusedLast7Days: { serial: string; model: string | null }[];
}

interface Battery {
  serial: string;
  model: string | null;
  batteryLevel: number | null;
  batteryPowered: boolean | null;
  batteryTemperature: number | null;
  storageUsedPercent: number | null;
}

interface FleetHealthData {
  connection: { total: number; online: number; busy: number; offline: number; unauthorized: number };
  sim: { known: number; withSim: number; percent: number | null };
  watchlist: Battery[];
}

interface CompositionData {
  byModel: { label: string | null; count: number }[];
  byOs: { label: string | null; platform?: string | null; count: number }[];
}

/**
 * Dashboard.
 *
 * Each section guards the field it actually uses, not the parent object. An
 * exception during render tears down the whole tree, so a single missing metric
 * used to blank the entire dashboard — including the others that arrived fine.
 */
export default function Dashboard() {
  const t = useT();
  const [live, setLive] = useState<LiveData | null>(null);
  const [sessions, setSessions] = useState<SessionsData | null>(null);
  const [topDevices, setTopDevices] = useState<TopDevicesData | null>(null);
  const [topUsers, setTopUsers] = useState<TopUsersData | null>(null);
  const [utilization, setUtilization] = useState<UtilizationData | null>(null);
  const [fleet, setFleet] = useState<FleetHealthData | null>(null);
  const [composition, setComposition] = useState<CompositionData | null>(null);
  const [providers, setProviders] = useState<any[] | null>(null);
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'super-admin';
  const [loading, setLoading] = useState(true);
  const [alerts, setAlerts] = useState<FarmAlert[]>([]);
  // The range applies to HISTORICAL tiles (sessions, top lists). The counters
  // and "busy now" are current state and ignore the range.
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'all'>('30d');
  const since = useMemo(() => {
    if (range === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); }
    if (range === '7d') return new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    if (range === '30d') return new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    // "all": a very early `from`, since no parameter gives the server 30 days, not all-time.
    return new Date('2000-01-01').toISOString();
  }, [range]);
  const rangeLabel = t(
    range === 'today' ? 'dash.rangeToday'
      : range === '7d' ? 'dash.range7d'
        : range === '30d' ? 'dash.range30d'
          : 'dash.rangeAll'
  );

  // Historical panels reload when the range changes.
  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [since]);

  // "Now" (counters + alerts) refreshes every 15s, regardless of the range.
  useEffect(() => {
    const interval = setInterval(() => {
      analyticsApi.live().then(setLive).catch(() => {});
      analyticsApi.fleetHealth().then(setFleet).catch(() => {});
      analyticsApi.providers().then((d) => setProviders(d.providers)).catch(() => {});
      alertApi.list().then((d) => setAlerts(d.alerts)).catch(() => {});
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  /**
   * Each panel loads on its own.
   *
   * This used to be a single `Promise.all`, so a refusal for ONE panel blanked the
   * whole dashboard — and a refusal is normal: the user ranking needs a permission
   * a tester lacks. A panel that may not be shown simply disappears; the rest of
   * the numbers stay.
   */
  async function loadAll() {
    const panels = [
      [() => analyticsApi.live(), setLive],
      [() => analyticsApi.sessions(since), setSessions],
      [() => analyticsApi.topDevices(10, since), setTopDevices],
      [() => analyticsApi.topUsers(10, since), setTopUsers],
      [() => analyticsApi.utilization(), setUtilization],
      [() => analyticsApi.fleetHealth(), setFleet],
      [() => analyticsApi.fleetComposition(), setComposition],
      [() => analyticsApi.providers().then((d) => d.providers), setProviders],
      [() => alertApi.list().then((d) => d.alerts), setAlerts],
    ] as const;

    await Promise.all(
      panels.map(async ([download, apply]) => {
        try {
          apply((await (download as () => Promise<any>)()) as never);
        } catch {
          // Missing permission or a transient failure of one route: the dashboard
          // refreshes every few seconds, and the other panels work.
        }
      })
    );
    setLoading(false);
  }

  if (loading) return <p className="text-content-muted p-8">{t('common.loading')}</p>;

  // Total time as a % of available capacity: device-hours / (phone count ×
  // window length). Hours alone say nothing without the fleet size. For "all"
  // the window is artificially huge (from=2000), so the percentage would be
  // falsely near zero — then we don't show it.
  const capacityPct = (() => {
    if (range === 'all' || !sessions?.period || !utilization?.totalDevices) return null;
    const windowH =
      (new Date(sessions.period.to).getTime() - new Date(sessions.period.from).getTime()) / 3_600_000;
    const power = windowH * utilization.totalDevices;
    return power > 0 ? Math.round((sessions.summary.totalDurationHours / power) * 100) : null;
  })();

  // Empty farm or a range with no activity: instead of flat zero bars and
  // empty lists we show one clear "no sessions" message.
  const noSession = !!sessions?.summary && sessions.summary.totalSessions === 0;

  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl font-bold text-content">{t('nav.dashboard')}</h1>
        <select
          value={range}
          onChange={(e) => setRange(e.target.value as typeof range)}
          aria-label={t('dash.rangeLabel')}
          className="px-3 py-1.5 border border-border-strong rounded-lg text-sm bg-surface text-content focus:outline-none focus:ring-2 focus:ring-brand-red"
        >
          <option value="today">{t('dash.rangeToday')}</option>
          <option value="7d">{t('dash.range7d')}</option>
          <option value="30d">{t('dash.range30d')}</option>
          <option value="all">{t('dash.rangeAll')}</option>
        </select>
      </div>

      {/*
        Alerts at the very top and only when there are any.
        A permanent "all good" box trains the eye to skip it —
        and then it stops working even when something does appear in it.
      */}
      {alerts.length > 0 && (
        <div className="mb-8 bg-surface rounded-lg shadow overflow-hidden">
          <div className="px-4 py-2 bg-warn-surface border-b border-warn-border flex items-center gap-2">
            <span className="text-warn-content text-sm font-medium">{t('alerts.title')}</span>
            <span className="text-xs bg-warn-border text-warn-content rounded-full px-2 py-0.5">
              {alerts.length}
            </span>
          </div>
          <ul>
            {alerts.map((a) => (
              <li
                key={a.id}
                className="px-4 py-2 border-b border-border-subtle last:border-0 flex items-start gap-3"
              >
                <span
                  className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
                    a.severity === 'critical' ? 'bg-danger-content' : 'bg-warn-content'
                  }`}
                  aria-hidden="true"
                />
                <span className="flex-1 text-sm text-content">{describeAlert(a, t)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Live stats cards */}
      {live && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          <StatCard label={t('devices.countTotal')} value={live.devices.total} />
          <StatCard label={t('devices.countOnline')} value={live.devices.online} color="text-ok-content" />
          <StatCard label={t('devices.countBusy')} value={live.devices.busy} color="text-warn-content" />
          <StatCard label={t('devices.countOffline')} value={live.devices.offline} color="text-content-faint" />
        </div>
      )}

      {/* Utilization + Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
        {utilization?.utilizationPercent != null && (
          <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
            <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.utilizationNow')}</h3>
            <div className="text-4xl font-bold text-content">{utilization.utilizationPercent}%</div>
            <p className="text-xs text-content-faint mt-1">
              {t('dash.devicesInUse', { used: utilization.busyNow, total: utilization.totalDevices })}
            </p>
          </div>
        )}
        {sessions?.summary && (
          <>
            <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
              <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.sessions')} · {rangeLabel}</h3>
              <div className="text-4xl font-bold text-content">{sessions.summary.totalSessions}</div>
              {sessions.summary.totalSessions > 0 ? (
                <p className="text-xs text-content-faint mt-1">
                  {t('dash.durationStats', {
                    median: formatDuration(sessions.summary.medianDurationSecs),
                    p90: formatDuration(sessions.summary.p90DurationSecs),
                    avg: formatDuration(sessions.summary.avgDurationSecs),
                  })}
                </p>
              ) : (
                <p className="text-xs text-content-faint mt-1">{t('dash.noSessionsYet')}</p>
              )}
              {sessions.summary.totalSessions > 0 && sessions.summary.timedOutSessions > 0 && (
                <p className="text-xs text-warn-content mt-1">
                  {t('dash.timedOutPct', {
                    pct: Math.round((sessions.summary.timedOutSessions / sessions.summary.totalSessions) * 100),
                  })}
                </p>
              )}
            </div>
            <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
              <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.totalUsage')}</h3>
              <div className="text-4xl font-bold text-content">{sessions.summary.totalDurationHours}h</div>
              <p className="text-xs text-content-faint mt-1">{t('dash.deviceHours')} · {rangeLabel}</p>
              {capacityPct != null && (
                <p className="text-xs text-content-faint mt-1">{t('dash.capacityPct', { pct: capacityPct })}</p>
              )}
            </div>
          </>
        )}
      </div>

      {/* Fleet health — "now" state, independent of the time range */}
      {fleet?.connection && (
        <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5 mb-8">
          <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.fleetHealth')}</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              {/* Connection breakdown — "unauthorized" separate from "offline",
                  because it's a different caretaker action (tap the screen vs. check the cable). */}
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                <Metric label={t('devices.countOnline')} value={fleet.connection.online} color="text-ok-content" />
                <Metric label={t('devices.countBusy')} value={fleet.connection.busy} color="text-warn-content" />
                <Metric label={t('devices.countOffline')} value={fleet.connection.offline} color="text-content-faint" />
                <Metric
                  label={t('dash.unauthorized')}
                  value={fleet.connection.unauthorized}
                  color={fleet.connection.unauthorized > 0 ? 'text-warn-content' : 'text-content-faint'}
                />
              </div>
              <div className="mt-4 pt-4 border-t border-border-subtle flex items-center justify-between text-sm">
                <span className="text-content-muted">{t('dash.simCoverage')}</span>
                <span className="font-medium text-content">
                  {fleet.sim.withSim}/{fleet.sim.known}
                  {fleet.sim.percent != null && (
                    <span className="text-content-faint ml-1">({fleet.sim.percent}%)</span>
                  )}
                </span>
              </div>
            </div>
            <div>
              <p className="text-xs text-content-faint mb-2">{t('dash.lowestBattery')}</p>
              {fleet.watchlist.length === 0 ? (
                <p className="text-sm text-content-faint">{t('dash.noBatteryData')}</p>
              ) : (
                <div className="space-y-1.5">
                  {fleet.watchlist.map((d) => (
                    <div key={d.serial} className="flex items-center justify-between text-sm gap-2">
                      <span className="font-medium truncate">{d.model ?? d.serial}</span>
                      <span className="flex items-center gap-2 flex-shrink-0">
                        {d.batteryTemperature != null && d.batteryTemperature >= 40 && (
                          <span className="text-xs text-danger-content">{Math.round(d.batteryTemperature)}°C</span>
                        )}
                        <span className={`font-medium ${batteryColor(d)}`}>
                          {d.batteryLevel}%{d.batteryPowered ? ' ⚡' : ''}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Providers health — admin-only; derived from provider heartbeats, so a
          provider with no devices (or a down one) is still visible here. */}
      {isAdmin && providers && (
        <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5 mb-8">
          <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.providers')}</h3>
          {providers.length === 0 ? (
            <p className="text-sm text-content-faint">{t('dash.noProviders')}</p>
          ) : (
            <div className="space-y-3">
              {providers.map((p) => (
                <div key={p.providerId} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span
                    className={`inline-block w-2 h-2 rounded-full flex-shrink-0 ${p.online ? 'bg-ok-content' : 'bg-content-faint'}`}
                    title={p.online ? 'online' : t('dash.providerOffline')}
                  />
                  <span className="font-medium text-content">{p.providerId}</span>
                  <span className="text-xs uppercase text-content-faint">{p.platform}</span>
                  {p.version && (
                    <span className="text-xs text-content-faint">v{p.version}{p.commit ? ` · ${p.commit}` : ''}</span>
                  )}
                  <span className="text-xs text-content-muted">{t('dash.providerDevices', { count: p.deviceCount ?? 0 })}</span>
                  {!p.online && <span className="text-xs text-content-faint">{t('dash.providerOffline')}</span>}
                  {Array.isArray(p.warnings) && p.warnings.map((w: string) => (
                    <span key={w} className="text-xs rounded px-1.5 py-0.5 text-warn-content border border-border-subtle">
                      {w === 'wda_team_unset' ? t('dash.warnWdaTeam') : w}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Active sessions */}
      {!!live?.activeSessions?.length && (
        <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5 mb-8">
          <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.activeSessions')}</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-content-muted border-b border-border-strong">
                  <th className="pb-2 font-medium">{t('devices.colUser')}</th>
                  <th className="pb-2 font-medium">{t('bookings.device')}</th>
                  <th className="pb-2 font-medium">{t('dash.colDuration')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {live.activeSessions.map((s) => (
                  <tr key={s.sessionId}>
                    <td className="py-2">{s.userName} <span className="text-content-faint text-xs">{s.userEmail}</span></td>
                    <td className="py-2 font-mono text-xs">{s.deviceModel ?? s.deviceSerial}</td>
                    <td className="py-2 text-content-muted">{formatDuration(s.durationSecs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
        {/* Fleet composition — what the fleet is made of: models and Android versions.
            "Now" state, independent of the time range. */}
        {composition && (composition.byModel.length > 0 || composition.byOs.length > 0) && (
          <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
            <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.fleetComposition')}</h3>
            <div className="grid grid-cols-2 gap-6">
              <DistributionList
                title={t('dash.byModel')}
                items={composition.byModel.map((r) => ({ label: r.label ?? t('dash.unknown'), count: r.count }))}
              />
              <DistributionList
                title={t('dash.byOs')}
                items={composition.byOs.map((r) => ({
                  label: r.label ? t(r.platform === 'ios' ? 'dash.iosVer' : 'dash.androidVer', { ver: r.label }) : t('dash.unknown'),
                  count: r.count,
                }))}
              />
            </div>
          </div>
        )}

        {/* Sessions per day */}
        {!!sessions?.perDay?.length && (
          <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
            <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.sessionsPerDay')}</h3>
            {noSession ? (
              <EmptyState text={t('dash.noSessionsRange', { range: rangeLabel })} />
            ) : (
              <>
                <div className="flex items-end gap-1 h-32">
                  {sessions.perDay.slice(-30).map((d) => {
                    const max = Math.max(...sessions.perDay.map((p) => p.count), 1);
                    // Up to ~88% height, so the number above the tallest bar
                    // has room to fit and doesn't spill out of the card.
                    const height = (d.count / max) * 88;
                    return (
                      <div
                        key={d.date}
                        className="flex-1 flex flex-col items-center justify-end h-full"
                        title={t('dash.dayTooltip', { date: d.date, count: d.count })}
                      >
                        {d.count > 0 && (
                          <span className="text-[9px] leading-none text-content-faint mb-0.5">{d.count}</span>
                        )}
                        <div
                          className="w-full bg-brand-navy/70 rounded-t min-h-[2px]"
                          style={{ height: `${height}%` }}
                        />
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-content-faint mt-2 text-center">{rangeLabel}</p>
              </>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
        {/* Top devices — we show the card once the panel loaded; an empty list
            is replaced by a message instead of disappearing without a trace. */}
        {topDevices?.topDevices && (
          <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
            <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.topDevices')}</h3>
            {topDevices.topDevices.length === 0 ? (
              <EmptyState text={t('dash.noDataRange', { range: rangeLabel })} />
            ) : (
              <div className="space-y-2">
                {topDevices.topDevices.map((d, i) => (
                  <div key={d.serial} className="flex items-center justify-between text-sm">
                    {/*
                      The serial next to the model, because the farm has several
                      units of the same phone — without it three "SM-A326B" rows
                      don't say which unit something happened on.
                    */}
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs text-content-faint w-5">{i + 1}.</span>
                      <span className="font-medium truncate">{d.model ?? d.serial}</span>
                      {d.formFactor && (
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded whitespace-nowrap ${
                            d.formFactor === 'tablet'
                              ? 'bg-brand-navy/15 text-content'
                              : 'bg-border-subtle text-content-muted'
                          }`}
                        >
                          {t(d.formFactor === 'tablet' ? 'dash.tablet' : 'dash.phone')}
                        </span>
                      )}
                      <span className="text-xs font-mono text-content-faint truncate">{d.serial}</span>
                      {d.osVersion && (
                        <span className="text-xs text-content-faint whitespace-nowrap">
                          {t(d.platform === 'ios' ? 'dash.iosVer' : 'dash.androidVer', { ver: d.osVersion })}
                        </span>
                      )}
                    </div>
                    <div className="text-right">
                      <span className="font-medium text-content">{d.sessionCount}</span>
                      <span className="text-xs text-content-faint ml-1">{t('dash.sessionsSuffix')}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Top users — the panel needs a permission; without it it stays `null` and
            the card isn't drawn (we don't show an empty state for something not allowed). */}
        {topUsers?.topUsers && (
          <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
            <h3 className="text-sm font-medium text-content-muted mb-3">{t('dash.topUsers')}</h3>
            {topUsers.topUsers.length === 0 ? (
              <EmptyState text={t('dash.noDataRange', { range: rangeLabel })} />
            ) : (
              <div className="space-y-2">
                {topUsers.topUsers.map((u, i) => (
                  <div key={u.email} className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-content-faint w-5">{i + 1}.</span>
                      <span className="font-medium">{u.name}</span>
                      <span className="text-xs text-content-faint">{u.email}</span>
                    </div>
                    <div className="text-right">
                      <span className="font-medium text-content">{formatDuration(u.totalDurationSecs)}</span>
                      <span className="text-xs text-content-faint ml-1">({u.sessionCount})</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Unused devices */}
      {!!utilization?.unusedLast7Days?.length && (
        <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
          <h3 className="text-sm font-medium text-content-muted mb-3">
            {t('dash.unusedDevices')}
          </h3>
          <div className="flex flex-wrap gap-2">
            {utilization.unusedLast7Days.map((d) => (
              <span
                key={d.serial}
                className="text-xs bg-danger-surface text-danger-content px-2 py-1 rounded"
              >
                {d.model ?? d.serial}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  color = 'text-content',
}: {
  label: string;
  value: number;
  color?: string;
}) {
  return (
    <div className="bg-surface rounded-xl shadow-sm border border-border-subtle p-5">
      <p className="text-sm text-content-muted">{label}</p>
      <p className={`text-3xl font-bold ${color}`}>{value}</p>
    </div>
  );
}

/** Single-line empty state inside a card — instead of disappearing without a trace. */
function EmptyState({ text }: { text: string }) {
  return <p className="text-sm text-content-faint py-6 text-center">{text}</p>;
}

/** Distribution list with a bar proportional to the largest item. */
function DistributionList({ title, items }: { title: string; items: { label: string; count: number }[] }) {
  const max = Math.max(...items.map((i) => i.count), 1);
  return (
    <div>
      <p className="text-xs text-content-faint mb-2">{title}</p>
      <div className="space-y-1.5">
        {items.map((it, idx) => (
          <div key={`${it.label}-${idx}`} className="text-sm">
            <div className="flex items-center justify-between mb-0.5 gap-2">
              <span className="truncate">{it.label}</span>
              <span className="text-content-muted flex-shrink-0">{it.count}</span>
            </div>
            <div className="h-1.5 rounded bg-border-subtle overflow-hidden">
              <div className="h-full bg-brand-navy/70" style={{ width: `${(it.count / max) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Metric({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className={`text-lg font-bold ${color}`}>{value}</span>
      <span className="text-xs text-content-muted">{label}</span>
    </span>
  );
}

/** Battery-percentage color: charging (ok), low (warning), critical. */
function batteryColor(d: { batteryLevel: number | null; batteryPowered: boolean | null }): string {
  if (d.batteryPowered) return 'text-ok-content';
  if (d.batteryLevel != null && d.batteryLevel <= 20) return 'text-danger-content';
  if (d.batteryLevel != null && d.batteryLevel <= 35) return 'text-warn-content';
  return 'text-content';
}

function formatDuration(secs: number): string {
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`;
}
