import type { Device, TouchAction, KeyAction } from '@mdf/shared';

/**
 * Abstraction layer for device providers.
 * AndroidProvider (Phase 1) and iOSProvider (Phase 3) implement this interface.
 */
export interface DeviceProvider {
  readonly platform: 'android' | 'ios';

  /** Start screen streaming for the given device */
  startScreenStream(serial: string): Promise<void>;

  /** Stop screen streaming */
  stopScreenStream(serial: string): Promise<void>;

  /** Send touch event */
  sendTouch(serial: string, action: TouchAction): Promise<void>;

  /** Send keyboard event */
  sendKey(serial: string, key: KeyAction): Promise<void>;

  /** Install application (APK for Android, IPA for iOS) */
  installApp(serial: string, path: string): Promise<void>;

  /** Execute shell command */
  executeCommand(serial: string, cmd: string): Promise<string>;

  /** Get device information */
  getDeviceInfo(serial: string): Promise<Partial<Device>>;

  /** Take screenshot, returns JPEG buffer */
  takeScreenshot(serial: string): Promise<Buffer>;

  /** Cleanup resources for a device */
  dispose(serial: string): Promise<void>;
}
