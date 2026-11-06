import { execFile } from 'node:child_process';
import { iosSimSummary } from './sim.js';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export type InfoSection = 'hardware' | 'battery' | 'storage';
export type InfoRunner = (binary: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, input?: string) => Promise<string>;

/** go-ios can wait forever for a tunnel response. The limit must also kill the
 * process, not just the HTTP promise, so refreshing doesn't leave copies behind. */
export const runInfoCommand: InfoRunner = async (binary, args, env, timeoutMs, input) => {
  const options = { env, timeout: timeoutMs, killSignal: 'SIGKILL' as const, maxBuffer: 1024 * 1024 };
  if (input !== undefined) return new Promise((resolve, reject) => {
    const child = execFile(binary, args, options, (err, stdout) => {
      if (err) reject(err); else resolve(stdout);
    });
    child.stdin?.end(input);
  });
  const { stdout } = await exec(binary, args, { env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  return stdout;
};

function usbFields(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of text.split('\n')) {
    // Nested dictionaries are indented; they aren't device fields.
    const match = /^([A-Za-z][A-Za-z0-9]*): (.*)$/.exec(line);
    if (match) fields[match[1]] = match[2].trim();
  }
  return fields;
}
function number(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}
function boolean(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}
function string(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

export async function readIosHardware(serial: string, env: NodeJS.ProcessEnv, run: InfoRunner = runInfoCommand): Promise<Record<string, unknown>> {
  try {
    const text = await run('ideviceinfo', ['-u', serial, '-x'], env, 4000);
    // The plist keeps separate carrier entries; flattening dropped the second SIM.
    const data = text.trimStart().startsWith('<')
      ? JSON.parse(await run('plutil', ['-convert', 'json', '-o', '-', '--', '-'], env, 1000, text))
      : usbFields(text);
    if (data && typeof data === 'object' && !Array.isArray(data)
      && ['ProductType', 'DeviceName', 'ProductVersion'].some(key => key in data)) return data;
  } catch { /* No USB tool: fall back to go-ios. */ }
  const data = JSON.parse(await run('ios', ['info', '--udid', serial], env, 6000));
  if (data && typeof data === 'object' && !Array.isArray(data)
    && ['ProductType', 'DeviceName', 'ProductVersion'].some(key => key in data)) return data;
  throw new Error('No iOS device information');
}

export async function readIosDeviceInfo(serial: string, env: NodeJS.ProcessEnv, run: InfoRunner = runInfoCommand) {
  const missing: InfoSection[] = [];
  const read = async (section: InfoSection, domain: string | null, goCommand: string, required: string[]) => {
    try {
      // Lockdown over USB works without RSD, which can be broken even with WDA running.
      const text = await run('ideviceinfo', ['-u', serial, ...(domain ? ['-q', domain] : [])], env, 4000);
      const data = usbFields(text);
      if (required.some(key => data[key] !== undefined)) return data as Record<string, unknown>;
    } catch { /* No libimobiledevice or USB error: keep the go-ios path. */ }
    try {
      const data: unknown = JSON.parse(await run('ios', [goCommand, '--udid', serial], env, 6000));
      if (data && typeof data === 'object' && !Array.isArray(data)
        && required.some(key => key in data)) return data as Record<string, unknown>;
    } catch { /* A failed section doesn't block the remaining data. */ }
    missing.push(section);
    return {} as Record<string, unknown>;
  };
  const [hardware, battery, storage] = await Promise.all([
    readIosHardware(serial, env, run).catch(() => { missing.push('hardware'); return {} as Record<string, unknown>; }),
    read('battery', 'com.apple.mobile.battery', 'batterycheck', ['HasBattery']),
    read('storage', 'com.apple.disk_usage', 'diskspace', ['TotalDiskCapacity', 'TotalBytes']),
  ]);
  const total = number(storage.TotalDiskCapacity ?? storage.TotalBytes);
  const free = number(storage.AmountDataAvailable ?? storage.FreeBytes);
  return {
    productType: string(hardware.ProductType), deviceName: string(hardware.DeviceName),
    osVersion: string(hardware.ProductVersion), buildVersion: string(hardware.BuildVersion),
    cpu: string(hardware.CPUArchitecture), modelNumber: string(hardware.ModelNumber),
    region: string(hardware.RegionInfo), timeZone: string(hardware.TimeZone), wifiAddress: string(hardware.WiFiAddress),
    sim: iosSimSummary(hardware),
    battery: boolean(battery.HasBattery) ? {
      level: number(battery.BatteryCurrentCapacity), charging: boolean(battery.BatteryIsCharging), external: boolean(battery.ExternalConnected),
    } : null,
    storage: total !== null && free !== null ? { totalBytes: total, freeBytes: free } : null,
    missingSections: missing,
  };
}
