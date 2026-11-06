/**
 * Device health in the list: battery, temperature, disk usage.
 *
 * The provider has collected this for a long time, but it was only visible after
 * opening a specific device — in a farm that meant reserving a phone only to find
 * it at 4% battery or overheating.
 *
 * Thresholds chosen for "can I run a test on this right now", not general hardware
 * hygiene.
 */

import { useT } from '../../lib/i18n/index.js';

/** Below this level a test likely won't finish. */
const BATTERY_CRITICAL = 15;
const BATTERY_LOW = 30;
/** Above this temperature Android starts throttling the CPU and tests fall apart. */
const TEMP_HOT = 40;
/** At this fill level APK installation starts failing. */
const STORAGE_FULL = 90;

/**
 * Health fields can be absent, not just empty.
 *
 * A device that never reported health, or a response carrying only some columns,
 * yielded `undefined` where the code checked only `null` — and crashed the render.
 * That took down not one row but the whole device list, since an exception in
 * render unmounts the entire tree.
 */
export interface DeviceHealthProps {
  batteryLevel?: number | null;
  batteryPowered?: boolean | null;
  batteryTemperature?: number | null;
  storageUsedPercent?: number | null;
}

function batteryTone(level: number, powered?: boolean | null): string {
  // A charging phone at 10% will soon be fine — no need to alarm.
  if (powered) return 'text-ok-content';
  if (level <= BATTERY_CRITICAL) return 'text-danger-content font-semibold';
  if (level <= BATTERY_LOW) return 'text-warn-content';
  return 'text-content-muted';
}

export default function DeviceHealth({
  batteryLevel,
  batteryPowered,
  batteryTemperature,
  storageUsedPercent,
}: DeviceHealthProps) {
  const t = useT();

  // `== null` covers both null and a missing field — deliberately loose comparison.
  if (batteryLevel == null && batteryTemperature == null) {
    return <span className="text-xs text-content-faint">{t('common.none')}</span>;
  }

  const hot = batteryTemperature != null && batteryTemperature >= TEMP_HOT;
  const diskFull =
    storageUsedPercent != null && storageUsedPercent >= STORAGE_FULL;

  return (
    <div className="flex items-center gap-2 text-xs whitespace-nowrap">
      {batteryLevel != null && (
        <span
          className={batteryTone(batteryLevel, batteryPowered)}
          title={
            batteryPowered ? t('health.charging') : t('health.onBattery')
          }
        >
          {batteryPowered ? '⚡' : ''}
          {batteryLevel}%
        </span>
      )}

      {batteryTemperature != null && (
        <span
          className={hot ? 'text-danger-content font-semibold' : 'text-content-faint'}
          title={hot ? t('health.hot') : t('health.batteryTemp')}
        >
          {batteryTemperature.toFixed(0)}°
        </span>
      )}

      {diskFull && (
        <span
          className="text-danger-content font-semibold"
          title={t('health.diskFull')}
        >
          {t('health.disk', { percent: storageUsedPercent })}
        </span>
      )}
    </div>
  );
}
