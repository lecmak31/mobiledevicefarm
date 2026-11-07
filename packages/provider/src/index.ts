import { execSync } from 'node:child_process';
import { Redis } from 'ioredis';
import pino from 'pino';
import { DeviceTracker } from './tracker.js';
import { DeviceWorker } from './worker.js';
import { startProviderApi } from './api.js';
import { config } from './config.js';
import { buildInfo } from './build-info.js';
import { isLoopbackOnly, networkCandidates, externalAddress } from './addresses.js';
import { scheduleRecovery, cancelRecovery } from './android/reconnect.js';
import { setTreeSource } from './recording/registry.js';
import { uiautomatorSource } from './recording/dump-uiautomator.js';
import { daemonDumpTree, isDaemonRunning } from './recording/dump-daemon.js';

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
});

const workers = new Map<string, DeviceWorker>();
let nextPort = config.WS_BASE_PORT;

function allocatePort(): number {
  return nextPort++;
}

async function main() {
  logger.info(
    { providerId: config.PROVIDER_ID, externalHost: externalAddress() },
    'MobileDeviceFarm Provider starting...'
  );

  /**
   * A warning visible at startup, not only once the viewer comes up empty.
   *
   * A loopback address in EXTERNAL_HOST works perfectly on a dev machine and
   * not at all on a server: the device list, control, and logs all work, only
   * the phone's image comes up for no one but the server itself. The symptom
   * looks like a broken stream but is plain configuration.
   */
  if (isLoopbackOnly(externalAddress())) {
    logger.warn(
      { externalHost: externalAddress() },
      'No network-visible address found — the phone image will only show in a browser on this machine. Set EXTERNAL_HOST manually.'
    );
  } else {
    // With several network interfaces the choice can be non-obvious, so we say
    // not just "this address" but also "these were the options" — a bad guess
    // is then visible right away, not only after someone reports an empty viewer.
    logger.info(
      {
        externalHost: externalAddress(),
        source: process.env.EXTERNAL_HOST ? 'configured' : 'detected',
        candidates: networkCandidates().map((k) => `${k.netInterface}=${k.address}`),
      },
      'Provider address as seen by browsers'
    );
  }

  /**
   * The machine's address change, stated outright.
   *
   * Devices announce the new address themselves on the next signal — but
   * without this log line the symptom looks like a stream failure. That's
   * exactly how it looked: a laptop moved to another network, phones healthy,
   * provider healthy, and the viewer stuck on "connecting".
   */
  let announced = externalAddress();
  setInterval(() => {
    const current = externalAddress();
    if (current === announced) return;
    logger.warn(
      { from: announced, to: current },
      'Machine address changed — devices will announce the new one on the next signal'
    );
    announced = current;
  }, 30_000).unref();

  // Clean up any leftover scrcpy from previous runs
  try {
    const { execSync } = await import('node:child_process');
    execSync('adb shell pkill -f scrcpy 2>/dev/null || true', { stdio: 'pipe' });
    execSync('adb forward --remove-all 2>/dev/null || true', { stdio: 'pipe' });
  } catch {}

  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 3,
  });

  // Provider-level heartbeat so the server's health view sees this provider and
  // its version, independent of how many devices it currently has.
  const PROVIDER_HEARTBEAT_MS = 15000;
  const providerHeartbeat = async () => {
    try {
      const snapshot = JSON.stringify({
        providerId: config.PROVIDER_ID, platform: 'android', version: buildInfo.version,
        commit: buildInfo.commit, deviceCount: workers.size, warnings: [] as string[], lastSeen: Date.now(),
      });
      await redis.sadd('mdf:providers', config.PROVIDER_ID);
      await redis.set(`mdf:provider:${config.PROVIDER_ID}`, snapshot);
      await redis.set(`mdf:provider:${config.PROVIDER_ID}:alive`, '1', 'EX', 45);
    } catch (err) { logger.warn({ err: (err as Error).message }, 'provider heartbeat failed'); }
  };
  void providerHeartbeat();
  setInterval(() => void providerHeartbeat(), PROVIDER_HEARTBEAT_MS);

  const tracker = new DeviceTracker();

  // Action log: where to get the UI tree to name the element that was hit.
  // First the daemon with a persistent UiAutomation (fast, phase 2b); if it
  // didn't come up or isn't answering, we fall back to lazy `uiautomator dump`.
  // With neither, the log keeps just the action trace.
  const treeLazily = uiautomatorSource(tracker);
  // While the daemon lives, a lazy dump can't connect (one UiAutomation per phone):
  // a busy daemon means "no name this time", not a doomed second connection.
  setTreeSource(async (serial) => (await daemonDumpTree(serial)) ?? (isDaemonRunning(serial) ? null : treeLazily(serial)));

  /**
   * Connection-problem symptoms — recorded before we start to treat them.
   *
   * USB failures used to look the same regardless of cause: the phone was
   * simply "offline". Without a distinction you can't answer whether a hung
   * transport dominates (which the computer can fix) or disappearance from the
   * bus (which means a trip to the cabinet) — and that answer decides whether
   * writing anything further is worth it.
   */
  tracker.on(
    'transition',
    async (event: { serial: string; from: string | null; to: string }) => {
      await redis
        .publish(
          'mdf:device:transition',
          JSON.stringify({ ...event, providerId: config.PROVIDER_ID, timestamp: Date.now() })
        )
        .catch(() => undefined);

      // Recovery only on a hung transport; on disappearance from the bus there
      // is nothing to reconnect.
      if (event.to === 'offline') {
        scheduleRecovery(event.serial, (result) => {
          void redis.publish(
            'mdf:device:transition',
            JSON.stringify({
              serial: result.serial,
              from: 'offline',
              to: result.succeeded ? 'reconnect-sent' : 'reconnect-failed',
              attempt: result.attemptNumber,
              providerId: config.PROVIDER_ID,
              timestamp: Date.now(),
            })
          );
        });
      } else {
        cancelRecovery(event.serial);
      }
    }
  );

  tracker.on('deviceConnected', async (serial: string) => {
    if (workers.has(serial)) {
      logger.warn({ serial }, 'Worker already exists, skipping');
      return;
    }

    const wsPort = allocatePort();
    const worker = new DeviceWorker({
      serial,
      wsPort,
      tracker,
      redis,
    });

    workers.set(serial, worker);

    try {
      await worker.start();
    } catch (err) {
      logger.error({ err, serial }, 'Failed to start device worker');
      workers.delete(serial);
    }
  });

  tracker.on('deviceDisconnected', async (serial: string) => {
    const worker = workers.get(serial);
    if (worker) {
      await worker.stop();
      workers.delete(serial);
    }
  });

  // Graceful shutdown
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down provider...');

    // Force exit after 3s no matter what
    setTimeout(() => {
      logger.warn('Force exit after timeout');
      process.exit(1);
    }, 3000).unref();

    // Kill scrcpy processes on device
    try {
      execSync('adb shell pkill -9 -f app_process 2>/dev/null || true', { stdio: 'ignore', timeout: 2000 });
      execSync('adb forward --remove-all 2>/dev/null || true', { stdio: 'ignore', timeout: 1000 });
    } catch {}

    // Stop workers
    Promise.all(
      Array.from(workers.values()).map((w) => w.stop().catch(() => {}))
    ).finally(() => {
      tracker.stop().catch(() => {});
      redis.disconnect();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGHUP', () => shutdown('SIGHUP'));

  try {
    await tracker.start();

    // Start provider internal API (for server to call device operations)
    await startProviderApi({
      port: config.PROVIDER_API_PORT,
      tracker,
      workers,
    });

  // State outright whether the phone image will go out encrypted. Without this
  // line the only way to check is to open the farm from another device and see
  // that the image doesn't come up.
  logger.info(
    { streams: config.TLS_CERT && config.TLS_KEY ? 'wss (encrypted)' : 'ws (unencrypted)' },
    'Stream address advertised to browsers'
  );

    logger.info('Provider is running, waiting for devices...');
  } catch (err) {
    logger.error({ err }, 'Failed to start tracker');
    logger.info('Make sure ADB server is running: adb start-server');
    process.exit(1);
  }
}

main();
