import type { TranslationKey } from '../lib/i18n/index.js';

/**
 * Presentation of usage-log events.
 *
 * Events are stored under a technical key (`device.control.release`) or — for the
 * generic hook — as a raw HTTP route (`POST /api/v1/...`). The log's audience is an
 * auditor, not the code's author, so here we translate keys into human labels, a
 * category and an emoji. An unknown key never disappears: it falls back to the raw
 * name so a newly added server event stays visible.
 */

/** Technical event key → label translation key. */
export const EVENT_LABELS: Record<string, TranslationKey> = {
  'device.control.acquire': 'audit.ev.controlAcquire',
  'device.control.release': 'audit.ev.controlRelease',
  'device.connection': 'audit.ev.connection',
  'device.session.timeout': 'audit.ev.sessionTimeout',
  'device.install': 'audit.ev.appInstall',
  'device.app.uninstall': 'audit.ev.appUninstall',
  'device.shell': 'audit.ev.shell',
  'device.screenshot': 'audit.ev.screenshot',
  'device.clipboard.read': 'audit.ev.clipboardRead',
  'device.record.download': 'audit.ev.recordDownload',
  'device.file.pull': 'audit.ev.filePull',
  'device.reboot': 'audit.ev.reboot',
  'device.retire': 'audit.ev.retire',
  'device.restore': 'audit.ev.restore',
  'device.remote-debug.enable': 'audit.ev.remoteDebugOn',
  'device.remote-debug.disable': 'audit.ev.remoteDebugOff',
  'booking.create': 'audit.ev.bookingCreate',
  'booking.cancel': 'audit.ev.bookingCancel',
  'booking.series.create': 'audit.ev.bookingSeriesCreate',
  'booking.series.cancel': 'audit.ev.bookingSeriesCancel',
  'token.create': 'audit.ev.tokenCreate',
  'token.revoke': 'audit.ev.tokenRevoke',
  'adbkey.add': 'audit.ev.adbKeyAdd',
  'adbkey.remove': 'audit.ev.adbKeyRemove',
  'settings.update': 'audit.ev.settingsUpdate',
  'user.login': 'audit.ev.login',
  'user.login.failed': 'audit.ev.loginFailed',
  'user.logout': 'audit.ev.logout',
  'user.register': 'audit.ev.register',
  'user.signup': 'audit.ev.signup',
  'user.password.change': 'audit.ev.passwordChange',
  'user.password.reset': 'audit.ev.passwordReset',
  'user.delete': 'audit.ev.userDelete',
};

/** Phone connection state → translation key (for `device.connection`). */
export const CONNECTION_STATES: Record<string, TranslationKey> = {
  online: 'audit.conn.online',
  device: 'audit.conn.device',
  offline: 'audit.conn.offline',
  removed: 'audit.conn.removed',
  unauthorized: 'audit.conn.unauthorized',
};

/**
 * Events where data leaves the phone. This is the crux of the audit trail when
 * testing hardened apps — we highlight them visually so they don't get lost.
 */
const ESCALATION_EVENTS = new Set([
  'device.file.pull',
  'device.record.download',
  'device.clipboard.read',
  'device.screenshot',
]);

/** Raw HTTP route from the generic hook: `POST /api/v1/...`. */
export function isHttpRoute(action: string): boolean {
  return /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s/.test(action);
}

/** Whether to highlight the row as "data left the device". */
export function isEscalation(action: string): boolean {
  return ESCALATION_EVENTS.has(action);
}

/** Duration in seconds → concise "3 min 58 s" / "45 s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.floor(s / 60);
  const rest = s % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}
