import { describe, expect, it, vi } from 'vitest';
import { cachedIosInfo, iosHealthSummary } from '../src/health.js';
import { readIosDeviceInfo } from '../src/device-info.js';

describe('Kondycja iOS w heartbeacie', () => {
  it('mapuje poziom baterii, zasilanie i pamięć bez wymyślania temperatury', async () => {
    const info = await readIosDeviceInfo('IOS1', {}, async (_binary, args) => args.includes('com.apple.mobile.battery')
      ? 'HasBattery: true\nBatteryCurrentCapacity: 100\nExternalConnected: true\n'
      : args.includes('com.apple.disk_usage') ? 'TotalDiskCapacity: 100\nAmountDataAvailable: 20\n'
      : 'ProductType: iPhone18,3\nSIMStatus: kCTSIMSupportSIMStatusNotInserted\n');
    expect(iosHealthSummary(info)).toEqual({ batteryLevel: 100, batteryPowered: true, batteryTemperature: null,
      storageUsedPercent: 80, sim: { slots: [], hasCard: false } });
  });
  it('brak odczytu nie wymazuje poprzednich danych baterii, pamięci ani SIM', async () => {
    const info = await readIosDeviceInfo('IOS1', {}, async (_binary, args) => {
      if (!args.includes('-q') && args[0] !== 'batterycheck' && args[0] !== 'diskspace') return 'ProductType: iPhone18,3\n';
      throw new Error('unavailable');
    });
    expect(iosHealthSummary(info)).toEqual({ batteryTemperature: null });
  });
  it('współdzieli równoległy odczyt, buforuje heartbeat i pozwala ręcznie odświeżyć', async () => {
    const read = vi.fn(async () => ({ level: 80 }));
    const cached = cachedIosInfo(read);
    await Promise.all([cached('IOS1'), cached('IOS1'), cached('IOS1', true)]);
    await cached('IOS1');
    expect(read).toHaveBeenCalledOnce();
    await cached('IOS1', true);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('błąd odczytu nie zostawia zablokowanej obietnicy na kolejne próby', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ level: 80 });
    const cached = cachedIosInfo(read);
    await expect(cached('IOS1')).rejects.toThrow('offline');
    expect(await cached('IOS1')).toEqual({ level: 80 });
  });
});
