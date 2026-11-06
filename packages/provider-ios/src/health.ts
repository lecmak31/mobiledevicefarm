import type { readIosDeviceInfo } from './device-info.js';
import type { IosSimSummary } from './sim.js';

export interface IosHealthSummary {
  batteryLevel?: number | null;
  batteryPowered?: boolean | null;
  batteryTemperature: number | null;
  storageUsedPercent?: number | null;
  sim?: IosSimSummary;
}

export function iosHealthSummary(info: Awaited<ReturnType<typeof readIosDeviceInfo>>): IosHealthSummary {
  const total = info.storage?.totalBytes;
  const free = info.storage?.freeBytes;
  const used = total && free !== undefined ? Math.round((total - free) / total * 100) : null;
  return { ...(info.battery ? { batteryLevel: info.battery.level, batteryPowered: info.battery.external } : {}),
    // The standard iOS read doesn't report temperature in a known unit.
    batteryTemperature: null,
    ...(used !== null && used >= 0 && used <= 100 ? { storageUsedPercent: used } : {}),
    // A missing read doesn't mean the card was removed: the subscriber keeps the previous SIM.
    ...(info.sim ? { sim: info.sim } : {}),
  };
}

/** Health data is more expensive than the heartbeat; we share the read and don't
 * stack more processes on a hung USB or after clicking the Device tab. */
export function cachedIosInfo<T>(read: (serial: string) => Promise<T>, ttlMs = 60_000) {
  const cache = new Map<string, { data?: T; time: number; pending?: Promise<T> }>();
  return (serial: string, refresh = false): Promise<T> => {
    const entry = cache.get(serial);
    if (entry?.pending) return entry.pending;
    if (!refresh && entry?.data !== undefined && Date.now() - entry.time < ttlMs) return Promise.resolve(entry.data);
    const next = { data: entry?.data, time: entry?.time ?? 0, pending: undefined as Promise<T> | undefined };
    cache.set(serial, next);
    next.pending = read(serial).then(data => { next.data = data; next.time = Date.now(); return data; })
      .finally(() => { next.pending = undefined; });
    return next.pending;
  };
}
