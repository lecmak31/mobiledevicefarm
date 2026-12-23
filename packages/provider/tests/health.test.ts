import { describe, it, expect } from 'vitest';
import { parseHealth, toSummary } from '../src/android/health.js';

/**
 * Parsing device health.
 *
 * The input is raw output from `dumpsys`, `df`, and `/proc/meminfo` - formats
 * that aren't a contract and differ between manufacturers and Android versions.
 * The values below come from real devices: Galaxy A32 (Android 13) and A34
 * (Android 16).
 *
 * Key property: missing data should yield `null`, not zero. A battery level of
 * zero in the device list is a false alarm - it looks like a dead phone but
 * means a failed read.
 */

const BATTERY_A34 = `Current Battery Service state:
  AC powered: true
  USB powered: false
  Wireless powered: false
  Max charging current: 1500000
  status: 2
  health: 2
  present: true
  level: 100
  scale: 100
  voltage: 4386
  temperature: 278
  technology: Li-ion`;

const MEMINFO = `MemTotal:        5652000 kB
MemFree:          312044 kB
MemAvailable:    2417508 kB
Buffers:            2048 kB`;

const DF = `Filesystem     1K-blocks    Used Available Use% Mounted on
/dev/block/dm-9 113349976 26905432  85850236  24% /data`;

const RAW = {
  battery: BATTERY_A34,
  meminfo: MEMINFO,
  ip: '192.168.100.51\n',
  wifi: '1\n',
  bluetooth: '0\n',
  thermal: '31200\n',
  df: DF,
};

describe('parseHealth', () => {
  it('reads the battery from dumpsys output', () => {
    const h = parseHealth(RAW);
    expect(h.battery.level).toBe(100);
    expect(h.battery.powered).toBe(true);
    expect(h.battery.voltage).toBe(4386);
  });

  it('converts the temperature to degrees Celsius', () => {
    // dumpsys reports tenths of a degree: 278 is 27.8°C, not 278°C.
    expect(parseHealth(RAW).battery.temperature).toBeCloseTo(27.8, 1);
  });

  it('converts the CPU temperature from millidegrees', () => {
    expect(parseHealth(RAW).thermal.cpuTemp).toBeCloseTo(31.2, 1);
  });

  it('detects USB power, not only AC', () => {
    const usb = parseHealth({
      ...RAW,
      battery: BATTERY_A34.replace('AC powered: true', 'AC powered: false').replace(
        'USB powered: false',
        'USB powered: true'
      ),
    });
    expect(usb.battery.powered).toBe(true);
  });

  it('computes disk usage from the second df line', () => {
    expect(parseHealth(RAW).disk.usedPercent).toBe(24);
  });

  it('computes memory usage from MemTotal and MemAvailable', () => {
    const h = parseHealth(RAW);
    expect(h.memory.totalKb).toBe(5652000);
    expect(h.memory.usedPercent).toBe(57);
  });

  it('reads the network state', () => {
    const h = parseHealth(RAW);
    expect(h.network.ip).toBe('192.168.100.51');
    expect(h.network.wifi).toBe(true);
    expect(h.network.bluetooth).toBe(false);
  });

  it('does not crash on empty input', () => {
    // A phone can refuse `adb shell` while adbd is restarting.
    const empty = parseHealth({
      battery: '',
      meminfo: '',
      ip: '',
      wifi: '',
      bluetooth: '',
      thermal: '',
      df: '',
    });
    expect(empty.battery.level).toBe(0);
    expect(empty.disk.usedPercent).toBe(0);
    expect(empty.network.ip).toBeNull();
    expect(empty.thermal.cpuTemp).toBeNull();
  });

  it('copes with df without a data row', () => {
    expect(parseHealth({ ...RAW, df: 'Filesystem 1K-blocks Used\n' }).disk.totalKb).toBe(0);
  });
});

describe('toSummary', () => {
  it('copies values into the device list summary', () => {
    const s = toSummary(parseHealth(RAW));
    expect(s).toEqual({
      batteryLevel: 100,
      batteryPowered: true,
      batteryTemperature: 27.8,
      storageUsedPercent: 24,
    });
  });

  it('turns a failed read into null rather than zero', () => {
    // This is the crux: 0% in the list looks like a dead phone but means no
    // data. An empty result should be empty.
    const s = toSummary(
      parseHealth({
        battery: '',
        meminfo: '',
        ip: '',
        wifi: '',
        bluetooth: '',
        thermal: '',
        df: '',
      })
    );
    expect(s.batteryLevel).toBeNull();
    expect(s.batteryTemperature).toBeNull();
    expect(s.storageUsedPercent).toBeNull();
  });
});
