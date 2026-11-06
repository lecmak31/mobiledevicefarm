import type { SimState } from './sim.js';
import type { DeviceTracker } from '../tracker.js';
import { executeShell } from './shell.js';

/**
 * Device health: battery, temperature, memory, disk, network.
 *
 * Two paths share the same parser: the `/info` endpoint (a full read on demand)
 * and the heartbeat (a summary in the device list). Parsing used to be inline
 * in the endpoint handler — the second path would have to duplicate it, and
 * after the first `dumpsys` format change the two would drift apart.
 */

export interface DeviceHealth {
  battery: {
    level: number;
    status: string | null;
    health: string | null;
    powered: boolean;
    /** Degrees Celsius; `dumpsys` reports tenths of a degree. */
    temperature: number;
    voltage: number;
  };
  memory: {
    totalKb: number;
    availableKb: number;
    usedKb: number;
    usedPercent: number;
  };
  disk: {
    totalKb: number;
    usedKb: number;
    usedPercent: number;
  };
  network: {
    ip: string | null;
    wifi: boolean;
    bluetooth: boolean;
    /** Wi-Fi network name — in app testing it often determines backend access. */
    ssid: string | null;
  };
  thermal: {
    cpuTemp: number | null;
  };
}

/** Summary that goes into the device list — only what one looks at daily. */
export interface HealthSummary {
  batteryLevel: number | null;
  batteryPowered: boolean | null;
  batteryTemperature: number | null;
  storageUsedPercent: number | null;
  /**
   * SIM cards. They rarely change, so they ride along with health (every
   * ~60 s) rather than a separate read — the phone is being queried then anyway.
   */
  sim?: SimState | null;
}

function value(text: string, key: string): string | null {
  const m = text.match(new RegExp(`${key}:\\s*(.+)`));
  return m ? m[1].trim() : null;
}

function memKb(meminfo: string, key: string): number {
  const m = meminfo.match(new RegExp(`${key}:\\s*(\\d+)`));
  return m ? parseInt(m[1], 10) : 0;
}

/** The second line of `df` is the data row: filesystem, size, used, free… */
function parseDf(raw: string): { totalKb: number; usedKb: number } {
  const lines = raw.trim().split('\n');
  if (lines.length < 2) return { totalKb: 0, usedKb: 0 };
  const parts = lines[1].trim().split(/\s+/);
  if (parts.length < 3) return { totalKb: 0, usedKb: 0 };
  return {
    totalKb: parseInt(parts[1], 10) || 0,
    usedKb: parseInt(parts[2], 10) || 0,
  };
}

/**
 * SSID from `cmd wifi status`. The format varies between versions, so we try
 * two patterns and reject "unknown ssid" (Wi-Fi with no connection). Unknown →
 * null, not a bogus name.
 */
function parseSsid(text: string): string | null {
  const m =
    text.match(/connected to\s+"?([^"\n]+?)"?\s*$/im) ??
    text.match(/SSID:\s*"?([^"\n,]+?)"?\s*(?:,|$)/im);
  const ssid = m?.[1]?.trim();
  if (!ssid || /unknown ssid/i.test(ssid)) return null;
  return ssid;
}

export function parseHealth(raw: {
  battery: string;
  meminfo: string;
  ip: string;
  wifi: string;
  bluetooth: string;
  thermal: string;
  df: string;
  ssid?: string;
}): DeviceHealth {
  const totalMem = memKb(raw.meminfo, 'MemTotal');
  const availMem = memKb(raw.meminfo, 'MemAvailable');
  const { totalKb: diskTotal, usedKb: diskUsed } = parseDf(raw.df);

  return {
    battery: {
      level: parseInt(value(raw.battery, 'level') ?? '0'),
      status: value(raw.battery, 'status'),
      health: value(raw.battery, 'health'),
      powered:
        value(raw.battery, 'AC powered') === 'true' ||
        value(raw.battery, 'USB powered') === 'true',
      temperature: parseInt(value(raw.battery, 'temperature') ?? '0') / 10,
      voltage: parseInt(value(raw.battery, 'voltage') ?? '0'),
    },
    memory: {
      totalKb: totalMem,
      availableKb: availMem,
      usedKb: totalMem - availMem,
      usedPercent:
        totalMem > 0 ? Math.round(((totalMem - availMem) / totalMem) * 100) : 0,
    },
    disk: {
      totalKb: diskTotal,
      usedKb: diskUsed,
      usedPercent: diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : 0,
    },
    network: {
      ip: raw.ip.trim() || null,
      wifi: raw.wifi.trim() === '1',
      bluetooth: raw.bluetooth.trim() === '1',
      ssid: parseSsid(raw.ssid ?? ''),
    },
    thermal: {
      cpuTemp: raw.thermal.trim() ? parseInt(raw.thermal.trim()) / 1000 : null,
    },
  };
}

/**
 * Reads health from the device. Each command is tolerated independently — a
 * phone with a stuck `df` should still return the battery level rather than
 * nothing at all.
 */
export async function collectHealth(
  tracker: DeviceTracker,
  serial: string
): Promise<DeviceHealth> {
  const run = (cmd: string) =>
    executeShell(tracker, serial, cmd).catch(() => '');

  const [battery, meminfo, ip, wifi, bluetooth, thermal, df, ssid] = await Promise.all([
    run('dumpsys battery'),
    run('cat /proc/meminfo'),
    // `grep -oP` (Perl regex + \K) doesn't exist in Android's toybox grep —
    // it returned "grep: Unknown option 'P'" instead of the address. `sed` with
    // BRE is portable; we take the first "src <ip>" from the route table.
    run("ip route | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p' | head -n 1"),
    run('settings get global wifi_on'),
    run('settings get global bluetooth_on'),
    run('cat /sys/class/thermal/thermal_zone0/temp'),
    run('df /data'),
    run('cmd wifi status'),
  ]);

  return parseHealth({ battery, meminfo, ip, wifi, bluetooth, thermal, df, ssid });
}

export function toSummary(health: DeviceHealth): HealthSummary {
  return {
    // A battery level of zero in practice means a failed read, not a dead
    // phone — better to show nothing than a false alarm.
    batteryLevel: health.battery.level > 0 ? health.battery.level : null,
    batteryPowered: health.battery.powered,
    batteryTemperature:
      health.battery.temperature > 0 ? health.battery.temperature : null,
    storageUsedPercent:
      health.disk.usedPercent > 0 ? health.disk.usedPercent : null,
  };
}
