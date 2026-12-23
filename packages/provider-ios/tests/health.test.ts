import { describe, expect, it, vi } from 'vitest';
import { cachedIosInfo, iosHealthSummary } from '../src/health.js';
import { readIosDeviceInfo } from '../src/device-info.js';

describe('iOS health in the heartbeat', () => {
  it('maps battery level, power and storage without inventing a temperature', async () => {
    const info = await readIosDeviceInfo('IOS1', {}, async (_binary, args) => args.includes('com.apple.mobile.battery')
      ? 'HasBattery: true\nBatteryCurrentCapacity: 100\nExternalConnected: true\n'
      : args.includes('com.apple.disk_usage') ? 'TotalDiskCapacity: 100\nAmountDataAvailable: 20\n'
      : 'ProductType: iPhone18,3\nSIMStatus: kCTSIMSupportSIMStatusNotInserted\n');
    expect(iosHealthSummary(info)).toEqual({ batteryLevel: 100, batteryPowered: true, batteryTemperature: null,
      storageUsedPercent: 80, sim: { slots: [], hasCard: false } });
  });
  it('a failed read does not erase previous battery, storage or SIM data', async () => {
    const info = await readIosDeviceInfo('IOS1', {}, async (_binary, args) => {
      if (!args.includes('-q') && args[0] !== 'batterycheck' && args[0] !== 'diskspace') return 'ProductType: iPhone18,3\n';
      throw new Error('unavailable');
    });
    expect(iosHealthSummary(info)).toEqual({ batteryTemperature: null });
  });
  it('shares a concurrent read, caches for the heartbeat and allows a manual refresh', async () => {
    const read = vi.fn(async () => ({ level: 80 }));
    const cached = cachedIosInfo(read);
    await Promise.all([cached('IOS1'), cached('IOS1'), cached('IOS1', true)]);
    await cached('IOS1');
    expect(read).toHaveBeenCalledOnce();
    await cached('IOS1', true);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('a read error does not leave a stuck promise for later attempts', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ level: 80 });
    const cached = cachedIosInfo(read);
    await expect(cached('IOS1')).rejects.toThrow('offline');
    expect(await cached('IOS1')).toEqual({ level: 80 });
  });
});
