import type { FarmAlert } from './api.js';
import type { TranslationKey } from './i18n/index.js';

/**
 * Alert text assembled at display time.
 *
 * The server used to store a finished sentence at detection time, so "silent for
 * 18 min" still said 18 an hour later, and Polish text didn't follow the UI
 * language. Here we compute the elapsed time from a reference point and take the
 * text from translations.
 */

type Translator = (key: TranslationKey, params?: Record<string, string | number>) => string;

/**
 * Human-readable time span.
 *
 * Minutes up to an hour, then whole hours — "147 min" takes mental division, and
 * past a day the hour count stops meaning anything.
 */
export function describePeriod(od: Date, t: Translator, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.round((now.getTime() - od.getTime()) / 60_000));
  if (minutes < 60) return t('alerts.unitMinutes', { n: minutes });

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('alerts.unitHours', { n: hours });

  return t('alerts.unitDays', { n: Math.floor(hours / 24) });
}

/** Device name as shown on the list: model plus serial number. */
function deviceName(alert: FarmAlert): string {
  return alert.model ? `${alert.model} (${alert.serial})` : alert.serial;
}

export function describeAlert(alert: FarmAlert, t: Translator, now: Date = new Date()): string {
  const details = alert.details ?? {};
  const name = deviceName(alert);

  // Older entries have no reference point — then we count from when the alert
  // was opened. That understates the time but doesn't lie about the direction.
  const point = (key: string) => {
    const value = details[key];
    const data = typeof value === 'string' ? new Date(value) : null;
    return data && !Number.isNaN(data.getTime()) ? data : new Date(alert.openedAt);
  };

  switch (alert.kind) {
    case 'offline':
      return t('alerts.offline', { name: name, time: describePeriod(point('since'), t, now) });

    case 'provider_down':
      return t('alerts.providerDown', {
        count: String(details.deviceCount ?? '?'),
        time: describePeriod(point('since'), t, now),
      });

    case 'version_mismatch':
      return t('alerts.versionMismatch', {
        provider: String(details.providerVersion ?? '?'),
        server: String(details.serverVersion ?? '?'),
      });

    case 'needs_authorization':
      return t('alerts.needsAuthorization', { name: name });

    case 'battery_low':
      return t('alerts.batteryLow', {
        name: name,
        level: String(details.batteryLevel ?? '?'),
      });

    case 'overheating':
      return t('alerts.overheating', {
        name: name,
        temp: Number(details.temperature ?? 0).toFixed(1),
        threshold: String(details.threshold ?? '?'),
      });

    case 'session_stuck':
      return t('alerts.sessionStuck', {
        name: name,
        time: describePeriod(point('since'), t, now),
        user: String(details.user ?? '?'),
      });

    default:
      // An unknown kind is always possible: the server can be one deploy ahead of
      // the browser. Then the stored message beats an empty slot.
      return alert.message;
  }
}
