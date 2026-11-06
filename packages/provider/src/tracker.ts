import AdbKit from '@devicefarmer/adbkit';
import type { Device as AdbKitDevice } from '@devicefarmer/adbkit';
// In ESM file context, default import wraps in { default: Adb }
const Adb: any = (AdbKit as any).default ?? AdbKit;
import { EventEmitter } from 'node:events';
import pino from 'pino';
import { config } from './config.js';

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
});

export interface TrackedDevice {
  serial: string;
  type: string; // 'device', 'offline', 'unauthorized', etc.
}

/**
 * adbkit events carry the device as `{ id, type }` — there is NO `serial`
 * field. Reading `device.serial` gave `undefined`, so hot-plugging a phone
 * created a worker for a device with serial "undefined" (`adb: error: device
 * 'undefined' not found`). Only the startup scan worked, because it alone read
 * `device.id`.
 *
 * We take the type straight from adbkit instead of declaring our own — if the
 * library renamed the field, the typecheck catches it rather than letting the
 * silent `undefined` come back.
 */
function toTracked(device: AdbKitDevice): TrackedDevice {
  return { serial: device.id, type: device.type };
}

export interface DeviceProperties {
  serial: string;
  model: string | null;
  manufacturer: string | null;
  marketName: string | null;
  sdkVersion: string | null;
  osVersion: string | null;
  abi: string | null;
  displayWidth: number | null;
  displayHeight: number | null;
  formFactor: 'tablet' | 'phone' | null;
}

/**
 * Tracks Android devices connected via ADB.
 * Emits 'deviceConnected', 'deviceDisconnected', 'deviceChanged' events.
 */
export class DeviceTracker extends EventEmitter {
  private client: ReturnType<typeof Adb.createClient>;
  private devices = new Map<string, TrackedDevice>();
  private tracker: any = null;

  constructor() {
    super();
    this.client = Adb.createClient({
      host: config.ADB_HOST,
      port: config.ADB_PORT,
    });
  }

  async start(): Promise<void> {
    logger.info(
      { host: config.ADB_HOST, port: config.ADB_PORT },
      'Starting ADB device tracker'
    );

    try {
      this.tracker = await this.client.trackDevices();
    } catch (err) {
      logger.error({ err }, 'Failed to connect to ADB server');
      throw err;
    }

    this.tracker.on('add', (raw: AdbKitDevice) => {
      const device = toTracked(raw);
      logger.info({ serial: device.serial, type: device.type }, 'Device added');
      this.devices.set(device.serial, device);

      this.emit('transition', { serial: device.serial, from: null, to: device.type });

      if (device.type === 'device') {
        this.emit('deviceConnected', device.serial);
      }
    });

    this.tracker.on('remove', (raw: AdbKitDevice) => {
      const device = toTracked(raw);
      logger.info({ serial: device.serial }, 'Device removed');
      /**
       * Disappearing from the adb list is a completely different symptom than a
       * hung transport. The first means "the phone isn't on the bus" — cable,
       * hub, port, and no command on the computer undoes it. The second can be
       * fixed remotely. Without a distinction both failures looked the same and
       * it wasn't clear whether to go to the cabinet or wait.
       */
      this.emit('transition', {
        serial: device.serial,
        from: this.devices.get(device.serial)?.type ?? null,
        to: 'removed',
      });
      this.devices.delete(device.serial);
      this.emit('deviceDisconnected', device.serial);
    });

    this.tracker.on('change', (raw: AdbKitDevice) => {
      const device = toTracked(raw);
      const previous = this.devices.get(device.serial);
      logger.info(
        { serial: device.serial, from: previous?.type ?? null, to: device.type },
        'Device state changed'
      );
      this.devices.set(device.serial, device);
      if (previous?.type !== device.type) {
        this.emit('transition', {
          serial: device.serial,
          from: previous?.type ?? null,
          to: device.type,
        });
      }

      // Emit only on an actual change in device readiness. Without this, every
      // 'change' event on a ready device (e.g. when replugging a neighboring USB
      // port) started another worker, while the previous one kept its port.
      const wasReady = previous?.type === 'device';
      const isReady = device.type === 'device';
      if (isReady === wasReady) return;

      if (isReady) {
        this.emit('deviceConnected', device.serial);
      } else {
        this.emit('deviceDisconnected', device.serial);
      }
    });

    // Initial scan — trackDevices only emits changes, not existing devices
    const existingDevices = await this.client.listDevices();
    for (const device of existingDevices) {
      const tracked = toTracked(device);
      logger.info({ serial: tracked.serial, type: tracked.type }, 'Existing device found');
      /**
       * The initial scan is an observation too.
       *
       * After the adb daemon fails, the provider recovers devices this way, not
       * through the `add` event. Without this entry the whole failure —
       * including the phones coming back — left no trace in the metrics, even
       * though it's one of the symptoms we want to count.
       */
      const prev = this.devices.get(tracked.serial);
      if (prev?.type !== tracked.type) {
        this.emit('transition', {
          serial: tracked.serial,
          from: prev?.type ?? null,
          to: tracked.type,
        });
      }
      this.devices.set(tracked.serial, tracked);
      if (tracked.type === 'device') {
        this.emit('deviceConnected', tracked.serial);
      }
    }

    this.tracker.on('end', () => {
      logger.warn('ADB tracker ended, will retry in 5s');
      /**
       * The adb daemon dying is its own symptom — it explains the situation
       * where all phones vanish in the same second. Without this entry it would
       * look like several cables failing at once.
       */
      this.emit('transition', { serial: '(adb)', from: 'device', to: 'adb-tracker-lost' });
      setTimeout(() => this.start(), 5000);
    });

    this.tracker.on('error', (err: Error) => {
      logger.error({ err }, 'ADB tracker error');
    });

    logger.info('ADB device tracker started');
  }

  /**
   * Get device properties via ADB shell commands.
   */
  async getDeviceProperties(serial: string): Promise<DeviceProperties> {
    const getProp = async (prop: string): Promise<string | null> => {
      try {
        const result = await this.client
          .getDevice(serial)
          .shell(`getprop ${prop}`);
        const output = await Adb.util.readAll(result);
        return output.toString().trim() || null;
      } catch {
        return null;
      }
    };

    const getScreenSize = async (): Promise<{
      width: number | null;
      height: number | null;
    }> => {
      try {
        const result = await this.client
          .getDevice(serial)
          .shell('wm size');
        const output = (await Adb.util.readAll(result)).toString().trim();
        // "Physical size: 1080x1920"
        const match = output.match(/(\d+)x(\d+)/);
        if (match) {
          return {
            width: parseInt(match[1], 10),
            height: parseInt(match[2], 10),
          };
        }
      } catch {}
      return { width: null, height: null };
    };

    const getScreenDensity = async (): Promise<number | null> => {
      try {
        const result = await this.client.getDevice(serial).shell('wm density');
        const output = (await Adb.util.readAll(result)).toString();
        // "Physical density: 440" (a second "Override density" line can be optional).
        // We take the physical one — the hardware form factor doesn't change when dp is overridden.
        const match = output.match(/Physical density:\s*(\d+)/);
        return match ? parseInt(match[1], 10) : null;
      } catch {
        return null;
      }
    };

    const [model, manufacturer, marketName, sdkVersion, osVersion, abi, screen, characteristics, density] =
      await Promise.all([
        getProp('ro.product.model'),
        getProp('ro.product.manufacturer'),
        getProp('ro.product.marketname'),
        getProp('ro.build.version.sdk'),
        getProp('ro.build.version.release'),
        getProp('ro.product.cpu.abi'),
        getScreenSize(),
        getProp('ro.build.characteristics'),
        getScreenDensity(),
      ]);

    // Phone or tablet. Two independent signals, because neither suffices alone:
    // `ro.build.characteristics` can be empty, and resolution in pixels without
    // density doesn't tell a dense phone from a sparser tablet.
    // A smallest width ≥ 600 dp is Android's "tablet" threshold.
    const features = (characteristics ?? '').split(',').map((s) => s.trim());
    const swDp =
      density && screen.width && screen.height
        ? Math.round(Math.min(screen.width, screen.height) / (density / 160))
        : null;
    let formFactor: 'tablet' | 'phone' | null = null;
    if (features.includes('tablet')) formFactor = 'tablet';
    else if (swDp != null) formFactor = swDp >= 600 ? 'tablet' : 'phone';
    else if (characteristics != null) formFactor = 'phone';

    return {
      serial,
      model,
      manufacturer,
      marketName,
      sdkVersion,
      osVersion,
      abi,
      displayWidth: screen.width,
      displayHeight: screen.height,
      formFactor,
    };
  }

  getConnectedDevices(): Map<string, TrackedDevice> {
    return this.devices;
  }

  getAdbClient() {
    return this.client;
  }

  async stop(): Promise<void> {
    if (this.tracker) {
      this.tracker.end();
      this.tracker = null;
    }
  }
}

/** Exported for tests — mapping adbkit events to a serial. */
export const __testing = { toTracked };
