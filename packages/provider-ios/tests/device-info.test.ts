import { describe, expect, it, vi } from 'vitest';
import { readIosDeviceInfo, runInfoCommand, type InfoRunner } from '../src/device-info.js';

const hardware = 'DeviceName: Test phone\nProductType: iPhone18,3\nProductVersion: 27.0\nCPUArchitecture: arm64e\n';
const battery = 'HasBattery: true\nBatteryCurrentCapacity: 80\nBatteryIsCharging: false\nExternalConnected: true\n';
const storage = 'TotalDiskCapacity: 256000000000\nAmountDataAvailable: 210000000000\n';
function usbRunner(): InfoRunner {
  return vi.fn(async (_binary, args) => args.includes('com.apple.mobile.battery') ? battery
    : args.includes('com.apple.disk_usage') ? storage : hardware);
}
describe('iOS device info without waiting for the tunnel', () => {
  it('reads hardware, battery and storage over USB, keeping false values and numbers', async () => {
    const run = usbRunner();
    const info = await readIosDeviceInfo('IOS1', {}, run);
    expect(info).toMatchObject({ productType: 'iPhone18,3', osVersion: '27.0', cpu: 'arm64e',
      battery: { level: 80, charging: false, external: true },
      storage: { totalBytes: 256000000000, freeBytes: 210000000000 }, missingSections: [],
    });
    expect(vi.mocked(run).mock.calls.every(call => call[0] === 'ideviceinfo')).toBe(true);
  });
  it('when the USB tool is missing, still supports the existing go-ios read', async () => {
    const run: InfoRunner = vi.fn(async (binary, args) => {
      if (binary === 'ideviceinfo') throw new Error('ENOENT');
      return JSON.stringify(args[0] === 'info' ? { ProductType: 'iPhone18,3' }
        : args[0] === 'batterycheck' ? { HasBattery: true, BatteryCurrentCapacity: 80, BatteryIsCharging: false }
        : { TotalBytes: 100, FreeBytes: 40 });
    });
    expect(await readIosDeviceInfo('IOS1', {}, run)).toMatchObject({
      productType: 'iPhone18,3', battery: { level: 80, charging: false },
      storage: { totalBytes: 100, freeBytes: 40 }, missingSections: [],
    });
  });
  it('a storage error does not block showing hardware and battery', async () => {
    const run: InfoRunner = async (binary, args, env, timeout) => {
      if (args.includes('com.apple.disk_usage') || args[0] === 'diskspace') throw new Error('RSD unavailable');
      return usbRunner()(binary, args, env, timeout);
    };
    expect(await readIosDeviceInfo('IOS1', {}, run)).toMatchObject({
      productType: 'iPhone18,3', battery: { level: 80 }, storage: null, missingSections: ['storage'],
    });
  });
  it('kills a process that never finishes reading', async () => {
    await expect(runInfoCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], process.env, 100))
      .rejects.toMatchObject({ killed: true, signal: 'SIGKILL' });
  });
  it('decodes the nested carrier plist and passes it to the SIM read', async () => {
    const run: InfoRunner = vi.fn(async (binary, args) => binary === 'plutil'
      ? JSON.stringify({ ProductType: 'iPhone18,3', CarrierBundleInfoArray: [{
        SIMStatus: 'kCTSIMSupportSIMStatusReady', CarrierName: 'Orange', IsEmbedded: true,
      }] }) : args.includes('-x') ? '<?xml version="1.0"?><plist></plist>'
      : args.includes('com.apple.mobile.battery') ? battery : storage);
    const info = await readIosDeviceInfo('IOS1', {}, run);
    expect(info.sim?.slots).toMatchObject([{ operator: 'Orange', type: 'esim', state: 'READY' }]);
    expect(vi.mocked(run).mock.calls.find(call => call[0] === 'plutil')?.[4]).toContain('<plist>');
  });

});
