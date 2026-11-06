import fs from 'node:fs';
import type { DeviceTracker } from '../tracker.js';

/**
 * Install APK on device via ADB.
 */
export async function installApk(
  tracker: DeviceTracker,
  serial: string,
  apkPath: string
): Promise<void> {
  if (!fs.existsSync(apkPath)) {
    throw new Error(`APK file not found: ${apkPath}`);
  }

  const client = tracker.getAdbClient();
  const device = client.getDevice(serial);
  await device.install(apkPath);
}

/**
 * Uninstall package from device.
 */
export async function uninstallPackage(
  tracker: DeviceTracker,
  serial: string,
  packageName: string
): Promise<void> {
  const client = tracker.getAdbClient();
  const device = client.getDevice(serial);
  await device.uninstall(packageName);
}
