import { assessHealth } from './health-report.js';
import Fastify, { type FastifyReply } from 'fastify';
import multipart from '@fastify/multipart';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import type { DeviceTracker } from './tracker.js';
import type { DeviceWorker } from './worker.js';
import { executeShell } from './android/shell.js';
import { adb, isDeviceSpec, isHostSpec, shellQuote } from './android/adb-args.js';
import { installApk } from './android/install.js';
import { getLogcatSnapshot } from './android/logcat.js';
import { takeScreenshot, rebootDevice } from './android/screenshot.js';
import { openUrlCommand, openUrlFailure } from './android/open-url.js';
import { readUiTree, lazyDumpCommand, UiTreeUnavailable } from './android/ui-tree.js';
import { loopbackOnly } from './loopback-only.js';
import {
  startRemoteDebug,
  stopRemoteDebug,
  getRemoteDebugStatus,
  NoAuthorizedKeysError,
} from './android/remote-debug.js';
import {
  enableInspect,
  inspectAt,
  inspectNode,
  inspectTree,
  inspectConsole,
  inspectConsoleEval,
  inspectConsoleClear,
  inspectStorage,
  inspectStorageClear,
  inspectStatus,
  disableInspect,
  prepareDevtools,
  closeDevtools,
  devtoolsStatus,
  NoWebviewError,
  DevtoolsOpenError,
  InspectNotEnabledError,
} from './android/webview-inspect.js';
import { listThirdPartyPackages, cleanupDevice } from './android/cleanup.js';
import { readPresentation, forgetPresentation } from './android/screen-presentation.js';
import { collectHealth } from './android/health.js';
import { audit, decodePng, parseTree, auditDiff } from './android/a11y-audit.js';
import {
  maxRecordingSeconds,
  recordingSize,
  showTouchesOnCommand,
  showTouchesRestoreCommand,
} from './android/screen-record.js';
import {
  QUERY_SERVICES_CMD,
  QUERY_TTS_CMD,
  needsTtsEngine,
  pickTtsEngine,
  talkbackServiceOrFallback,
  EXTRA_SETTINGS_CMD,
  parseExtra,
  parseDensity,
  extraSettingsCommands,
  nextEnabledServices,
  isTalkbackRunning,
} from './android/accessibility.js';
import {
  startLogcatCapture,
  stopLogcatCapture,
  pruneArtifacts,
} from './android/logcat-capture.js';
import {
  startActionRecording,
  stopActionRecording,
  recordAction,
} from './recording/registry.js';
import {
  startDaemon,
  stopDaemon,
  daemonDumpTree,
  isDaemonRunning,
  daemonOwned,
  daemonKept,
} from './recording/dump-daemon.js';
import { isDeviceSerial, isSessionId } from '@mdf/shared';

const logger = pino({ level: 'info' });

interface ProviderApiOptions {
  port: number;
  tracker: DeviceTracker;
  workers: Map<string, DeviceWorker>;
}

/**
 * Internal HTTP API for the provider.
 * The main API server calls these endpoints to interact with devices.
 */
export async function startProviderApi(options: ProviderApiOptions) {
  const { port, tracker, workers } = options;

  const app = Fastify({ logger: false });
  loopbackOnly(app);

  await app.register(multipart, {
    limits: { fileSize: 500 * 1024 * 1024 }, // 500MB max APK
  });

  // Identifiers that name files and adb targets must look like what they claim
  // to be before anything uses them - the server checks too, this API does not
  // rely on it (see @mdf/shared device-ids).
  app.addHook('preValidation', async (request, reply) => {
    const serial = (request.params as { serial?: unknown } | undefined)?.serial;
    if (serial !== undefined && !isDeviceSerial(serial)) {
      return reply.status(400).send({ error: 'Invalid device serial', code: 'invalid_serial' });
    }
    const body = request.body as { sessionId?: unknown } | undefined;
    if (body && typeof body === 'object' && body.sessionId !== undefined && !isSessionId(body.sessionId)) {
      return reply.status(400).send({ error: 'Invalid session id', code: 'invalid_session_id' });
    }
  });

  // Check device exists and is connected
  app.addHook('preHandler', async (request, reply) => {
    const serial = (request.params as any)?.serial;
    if (serial && !workers.has(serial)) {
      return reply.status(404).send({ error: `Device ${serial} not found on this provider` });
    }
  });

  // POST /devices/:serial/shell
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/shell',
    async (request, reply) => {
      const { command } = request.body as { command: string };
      if (!command) {
        return reply.status(400).send({ error: 'command is required' });
      }

      const output = await executeShell(tracker, request.params.serial, command);
      return reply.send({ output });
    }
  );

  // GET /devices/:serial/logcat?lines=100
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/logcat',
    async (request, reply) => {
      const query = request.query as { lines?: string };
      const lines = parseInt(query.lines ?? '100', 10);
      const output = await getLogcatSnapshot(tracker, request.params.serial, lines);
      return reply.send({ lines: output });
    }
  );

  // GET /devices/:serial/screenshot
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/screenshot',
    async (request, reply) => {
      const png = await takeScreenshot(request.params.serial);
      return reply.header('Content-Type', 'image/png').send(png);
    }
  );

  // POST /devices/:serial/install (multipart APK upload)
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/install',
    async (request, reply) => {
      const file = await request.file();
      if (!file) {
        return reply.status(400).send({ error: 'APK file is required' });
      }

      // Save to temp file
      const tmpDir = os.tmpdir();
      const tmpPath = path.join(tmpDir, `mdf-${Date.now()}-${file.filename}`);

      const writeStream = fs.createWriteStream(tmpPath);
      await new Promise<void>((resolve, reject) => {
        file.file.pipe(writeStream);
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
      });

      try {
        await installApk(tracker, request.params.serial, tmpPath);
        return reply.send({ message: 'APK installed successfully' });
      } finally {
        fs.unlinkSync(tmpPath);
      }
    }
  );

  // POST /devices/:serial/input — type text on device
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/input',
    async (request, reply) => {
      const { text } = request.body as { text?: string };
      if (!text) {
        return reply.status(400).send({ error: 'text is required' });
      }
      // Escape special characters for adb shell input
      const escaped = text.replace(/(['"\\$`!&|;()<> ])/g, '\\$1');
      await executeShell(tracker, request.params.serial, `input text "${escaped}"`);
      // Action log: keyboard typing goes through this route, not the scrcpy
      // socket, so the worker's hook wouldn't see it. No-op when not recording.
      recordAction(request.params.serial, { type: 'text', text });
      return reply.send({ message: 'Text input sent' });
    }
  );

  // POST /devices/:serial/camera — open the camera via an intent, not a keypress.
  //
  // A hardware KEYCODE_CAMERA isn't handled on stock Android/Pixel (no physical
  // shutter, no default handler), so the "Camera" button sat silent there for no
  // reason visible to the user. The intent opens the default camera app on every
  // phone that has a camera.
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/camera',
    async (request, reply) => {
      await executeShell(
        tracker,
        request.params.serial,
        'am start -a android.media.action.STILL_IMAGE_CAMERA'
      );
      return reply.send({ message: 'Camera opened' });
    }
  );

  // POST /devices/:serial/open-url — open URL in default browser
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/open-url',
    async (request, reply) => {
      const url = (request.body as { url?: unknown } | undefined)?.url;
      if (typeof url !== 'string' || !url) {
        return reply.status(400).send({ error: 'url is required', code: 'invalid_url' });
      }
      const output = await executeShell(tracker, request.params.serial, openUrlCommand(url));
      // Nothing on the phone can open it (e.g. an app link without the app installed).
      const failure = openUrlFailure(output);
      if (failure) {
        return reply.status(422).send({ error: failure, code: 'url_not_handled' });
      }
      return reply.send({ message: 'URL opened' });
    }
  );

  // GET /devices/:serial/clipboard — get clipboard content
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/clipboard',
    async (request, reply) => {
      // Via scrcpy — on Android 10+ reading the clipboard from the shell is
      // restricted, and `service call clipboard` on newer versions throws
      // (the parser turned that into garbage). scrcpy reads it correctly.
      const worker = workers.get(request.params.serial);
      if (worker) {
        const text = await worker.getClipboard();
        return reply.send({ text });
      }
      // Fallback when there's no worker — with a hardened parser (exception → empty).
      const output = await executeShell(
        tracker,
        request.params.serial,
        `service call clipboard 2 i32 1 i32 0`
      );
      return reply.send({ text: parseClipboardOutput(output) });
    }
  );

  // POST /devices/:serial/clipboard — set clipboard content
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/clipboard',
    async (request, reply) => {
      const { text } = request.body as { text?: string };
      if (text === undefined) {
        return reply.status(400).send({ error: 'text is required' });
      }
      // Use am broadcast to set clipboard (works on most Android versions)
      await executeShell(
        tracker,
        request.params.serial,
        `am broadcast -a clipper.set -e text '${text.replace(/'/g, "'\\''")}'`
      );
      // Fallback: input via adb
      await executeShell(
        tracker,
        request.params.serial,
        `input text "${text.replace(/(['"\\$`!&|;()<> ])/g, '\\$1')}"`
      );
      return reply.send({ message: 'Clipboard set' });
    }
  );

  // POST /devices/:serial/reboot
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/reboot',
    async (request, reply) => {
      const { mode } = (request.body ?? {}) as { mode?: string };
      await rebootDevice(request.params.serial, mode);
      return reply.send({ message: 'Device rebooting' });
    }
  );

  // POST /devices/:serial/logcat-capture/start — collect the log for the session's duration
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/logcat-capture/start',
    async (request, reply) => {
      const { sessionId } = (request.body ?? {}) as { sessionId?: string };
      if (!sessionId) {
        return reply.status(400).send({ error: 'sessionId is required' });
      }

      const handle = await startLogcatCapture(request.params.serial, sessionId);
      return reply.send({ started: Boolean(handle) });
    }
  );

  // POST /devices/:serial/logcat-capture/stop
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/logcat-capture/stop',
    async (request, reply) => {
      const { sessionId } = (request.body ?? {}) as { sessionId?: string };
      if (!sessionId) {
        return reply.status(400).send({ error: 'sessionId is required' });
      }

      const result = await stopLogcatCapture(sessionId);
      return reply.send({ result });
    }
  );

  // POST /devices/:serial/recording/start — action log for the session's duration
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/recording/start',
    async (request, reply) => {
      const { sessionId, redact } = (request.body ?? {}) as {
        sessionId?: string;
        redact?: boolean;
      };
      if (!sessionId) {
        return reply.status(400).send({ error: 'sessionId is required' });
      }

      const started = await startActionRecording(request.params.serial, sessionId, {
        redactPassword: redact === true,
      });
      // Naming daemon in the background — startup can be slow (windows arrive
      // after connect) and the session shouldn't wait for it. Until it's ready,
      // names come from the lazy dump; if the daemon never comes up, it stays lazy.
      void startDaemon(request.params.serial, { keep: true }).catch(() => undefined);
      return reply.send({ started });
    }
  );

  // POST /devices/:serial/recording/stop
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/recording/stop',
    async (request, reply) => {
      const { sessionId } = (request.body ?? {}) as { sessionId?: string };
      if (!sessionId) {
        return reply.status(400).send({ error: 'sessionId is required' });
      }

      const result = await stopActionRecording(request.params.serial, sessionId);
      stopDaemon(request.params.serial);
      return reply.send({ result });
    }
  );

  // POST /devices/:serial/stream/disconnect — close viewers when the session ends
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/stream/disconnect',
    async (request, reply) => {
      const worker = workers.get(request.params.serial);
      const disconnected = worker ? worker.disconnectViewers('session released') : 0;
      return reply.send({ disconnected });
    }
  );

  // GET /artifacts/actions/:sessionId — fetch the action log.
  //
  // We serve UNCOMPRESSED NDJSON, not .gz: the log is tiny and meant to be read,
  // and browsers (Safari) may decompress the downloaded archive themselves and
  // leave a `.gz` file that "can't be unpacked". Without gzip there's nothing to
  // unpack — the file opens directly. On disk it stays gzipped.
  app.get<{ Params: { sessionId: string } }>(
    '/artifacts/actions/:sessionId',
    async (request, reply) => {
      const { artifactsDir } = await import('./android/logcat-capture.js');
      const path = await import('node:path');
      const { gunzipSync } = await import('node:zlib');
      if (!/^[0-9a-f-]{36}$/i.test(request.params.sessionId)) {
        return reply.status(400).send({ error: 'Invalid session id' });
      }

      const file = path.join(
        artifactsDir(),
        `actions-${request.params.sessionId}.jsonl.gz`
      );
      if (!fs.existsSync(file)) {
        return reply.status(404).send({ error: 'Artifact not found' });
      }

      let content: Buffer;
      try {
        content = gunzipSync(fs.readFileSync(file));
      } catch {
        return reply.status(500).send({ error: 'Could not read artifact' });
      }

      return reply
        .header('Content-Type', 'application/x-ndjson; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="actions-${request.params.sessionId}.jsonl"`
        )
        .send(content);
    }
  );

  // GET /artifacts/crash/:sessionId — crashes (crash/ANR) from the session as NDJSON
  app.get<{ Params: { sessionId: string } }>(
    '/artifacts/crash/:sessionId',
    async (request, reply) => {
      const { readCrashArtifact } = await import('./android/crash-detect.js');
      if (!/^[0-9a-f-]{36}$/i.test(request.params.sessionId)) {
        return reply.status(400).send({ error: 'Invalid session id' });
      }
      const content = readCrashArtifact(request.params.sessionId);
      if (!content) return reply.status(404).send({ error: 'Artifact not found' });
      return reply
        .header('Content-Type', 'application/x-ndjson; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="crash-${request.params.sessionId}.jsonl"`)
        .send(content);
    }
  );

  // GET /artifacts/logcat/:sessionId — fetch the collected log
  app.get<{ Params: { sessionId: string } }>(
    '/artifacts/logcat/:sessionId',
    async (request, reply) => {
      const { artifactsDir } = await import('./android/logcat-capture.js');
      const path = await import('node:path');
      // The session id is a UUID from the database; we check its shape so a
      // crafted name can't escape the artifacts directory.
      if (!/^[0-9a-f-]{36}$/i.test(request.params.sessionId)) {
        return reply.status(400).send({ error: 'Invalid session id' });
      }

      const file = path.join(
        artifactsDir(),
        `logcat-${request.params.sessionId}.log.gz`
      );
      if (!fs.existsSync(file)) {
        return reply.status(404).send({ error: 'Artifact not found' });
      }

      return reply
        .header('Content-Type', 'application/gzip')
        .header(
          'Content-Disposition',
          `attachment; filename="logcat-${request.params.sessionId}.log.gz"`
        )
        .send(fs.createReadStream(file));
    }
  );

  // POST /artifacts/prune — retention, called periodically by the server
  app.post('/artifacts/prune', async (request, reply) => {
    const { days } = (request.body ?? {}) as { days?: number };
    const removed = await pruneArtifacts(days ?? 14);
    return reply.send({ removed });
  });

  // GET /devices/:serial/packages — snapshot of user packages (session baseline)
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/packages',
    async (request, reply) => {
      const packages = await listThirdPartyPackages(tracker, request.params.serial);
      return reply.send({ packages });
    }
  );

  // POST /devices/:serial/cleanup — restore the device to its snapshot state
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/cleanup',
    async (request, reply) => {
      const { baseline, keepRunning, keepInstalled } = (request.body ?? {}) as {
        baseline?: string[] | null;
        keepRunning?: string[];
        keepInstalled?: string[];
      };
      if (baseline !== null && !Array.isArray(baseline)) {
        return reply
          .status(400)
          .send({ error: 'baseline must be a list of packages or null' });
      }

      // A recording cut off by the end of the session (or a provider restart)
      // must not leave the taps on for the next person.
      await executeShell(tracker, request.params.serial, showTouchesRestoreCommand()).catch(() => undefined);

      const report = await cleanupDevice(
        tracker,
        request.params.serial,
        baseline ?? null,
        Array.isArray(keepRunning) ? keepRunning : [],
        Array.isArray(keepInstalled) ? keepInstalled : []
      );
      logger.info(
        {
          serial: request.params.serial,
          uninstalled: report.uninstalled.length,
          stopped: report.stopped.length,
          failed: report.failed.length,
        },
        'Device cleanup finished'
      );
      return reply.send({ report });
    }
  );

  // POST /devices/:serial/remote-debug/enable
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/remote-debug/enable',
    async (request, reply) => {
      const { allowedKeys } = (request.body ?? {}) as { allowedKeys?: string[] };

      try {
        const result = await startRemoteDebug(
          tracker.getAdbClient(),
          request.params.serial,
          allowedKeys ?? []
        );
        return reply.send({ enabled: true, ...result });
      } catch (err) {
        if (err instanceof NoAuthorizedKeysError) {
          // A bridge without key control would give a shell to anyone on the
          // network — we'd rather refuse and tell the user what's missing.
          return reply.status(412).send({ error: err.message, code: 'no_adb_keys' });
        }
        throw err;
      }
    }
  );

  // POST /devices/:serial/remote-debug/disable
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/remote-debug/disable',
    async (request, reply) => {
      await stopRemoteDebug(request.params.serial);
      return reply.send({ enabled: false });
    }
  );

  // POST /devices/:serial/inspect/enable — open a CDP session to a debuggable WebView
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/enable',
    async (request, reply) => {
      try {
        const result = await enableInspect(tracker, request.params.serial);
        return reply.send({ enabled: true, ...result });
      } catch (err) {
        if (err instanceof NoWebviewError || err instanceof DevtoolsOpenError) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        throw err;
      }
    }
  );

  // POST /devices/:serial/inspect/at — element under a screen fraction (0..1)
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/at',
    async (request, reply) => {
      const { x, y } = (request.body ?? {}) as { x?: number; y?: number };
      if (typeof x !== 'number' || typeof y !== 'number') {
        return reply.status(400).send({ error: 'x and y (0..1 fractions) are required' });
      }
      try {
        return reply.send(await inspectAt(request.params.serial, x, y));
      } catch (err) {
        if (err instanceof InspectNotEnabledError) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        throw err;
      }
    }
  );

  // POST /devices/:serial/inspect/tree — the whole page's element tree (capped)
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/tree',
    async (request, reply) => {
      try {
        return reply.send(await inspectTree(request.params.serial));
      } catch (err) {
        if (err instanceof InspectNotEnabledError) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        throw err;
      }
    }
  );

  // POST /devices/:serial/inspect/node — details for a node by child-index path
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/node',
    async (request, reply) => {
      const { path } = (request.body ?? {}) as { path?: number[] };
      if (!Array.isArray(path) || !path.every((n) => Number.isInteger(n))) {
        return reply.status(400).send({ error: 'path (array of child indices) is required' });
      }
      try {
        return reply.send(await inspectNode(request.params.serial, path));
      } catch (err) {
        if (err instanceof InspectNotEnabledError) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        throw err;
      }
    }
  );

  // Console + storage share the "not enabled → 409" shape.
  const inspectGuard = async (reply: FastifyReply, fn: () => Promise<unknown> | unknown) => {
    try {
      return reply.send(await fn());
    } catch (err) {
      if (err instanceof InspectNotEnabledError) {
        return reply.status(409).send({ error: err.message, code: err.code });
      }
      throw err;
    }
  };

  // POST /devices/:serial/inspect/console — buffered console/exception/log entries
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/console',
    async (request, reply) => inspectGuard(reply, () => inspectConsole(request.params.serial))
  );

  // POST /devices/:serial/inspect/console/eval — run an expression (Console REPL)
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/console/eval',
    async (request, reply) => {
      const { expression } = (request.body ?? {}) as { expression?: string };
      if (typeof expression !== 'string' || !expression.trim()) {
        return reply.status(400).send({ error: 'expression is required' });
      }
      return inspectGuard(reply, () => inspectConsoleEval(request.params.serial, expression));
    }
  );

  // POST /devices/:serial/inspect/console/clear
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/console/clear',
    async (request, reply) => inspectGuard(reply, () => inspectConsoleClear(request.params.serial))
  );

  // POST /devices/:serial/inspect/storage — localStorage/sessionStorage/cookies
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/storage',
    async (request, reply) => inspectGuard(reply, () => inspectStorage(request.params.serial))
  );

  // POST /devices/:serial/inspect/storage/clear
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/storage/clear',
    async (request, reply) => inspectGuard(reply, () => inspectStorageClear(request.params.serial))
  );

  // GET /devices/:serial/inspect/status
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/status',
    async (request, reply) => reply.send(inspectStatus(request.params.serial))
  );

  // POST /devices/:serial/inspect/disable
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/disable',
    async (request, reply) => {
      await disableInspect(request.params.serial);
      return reply.send({ enabled: false });
    }
  );

  // POST /devices/:serial/inspect/devtools/prepare — ready a page target for the
  // full Chrome DevTools frontend (takes over from the inspector). The frontend
  // then connects to the stream port at /devtools/<ticket>.
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/devtools/prepare',
    async (request, reply) => {
      if (!workers.has(request.params.serial)) return reply.status(404).send({ error: 'Device not found' });
      try {
        return reply.send(await prepareDevtools(tracker, request.params.serial));
      } catch (err) {
        if (err instanceof NoWebviewError) {
          return reply.status(409).send({ error: err.message, code: err.code });
        }
        throw err;
      }
    }
  );

  // POST /devices/:serial/inspect/devtools/close
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/devtools/close',
    async (request, reply) => {
      closeDevtools(request.params.serial);
      return reply.send({ open: false });
    }
  );

  // GET /devices/:serial/inspect/devtools/status
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/inspect/devtools/status',
    async (request, reply) => reply.send(devtoolsStatus(request.params.serial))
  );

  // POST /devices/:serial/rotate — rotate device screen
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/rotate',
    async (request, reply) => {
      const worker = workers.get(request.params.serial);
      if (!worker) return reply.status(404).send({ error: 'Device not found' });

      // A phone in the rack lies flat, so the sensor always reports "portrait"
      // and undoes the rotation in a fraction of a second. With auto-rotate on
      // you can't rotate the screen from outside — the only way anyone rotates a
      // phone in the farm. The original setting is restored when the device is released.
      await executeShell(
        tracker,
        request.params.serial,
        'settings put system accelerometer_rotation 0'
      ).catch(() => undefined);

      await worker.sendControl({ type: 'rotate' });

      // We respond with what actually happened. Always sending "rotated" meant
      // the user kept clicking without knowing why nothing changed.
      const rotated = await worker.waitForResize();
      return reply.send({ message: 'Device rotated', rotated });
    }
  );

  // POST /devices/:serial/screen-power — turn screen on/off
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/screen-power',
    async (request, reply) => {
      const { mode } = request.body as { mode?: number };
      if (mode === undefined) return reply.status(400).send({ error: 'mode is required (0=off, 2=on)' });
      const worker = workers.get(request.params.serial);
      if (!worker) return reply.status(404).send({ error: 'Device not found' });
      await worker.sendControl({ type: 'screenPower', mode });
      return reply.send({ message: mode === 0 ? 'Screen off' : 'Screen on' });
    }
  );

  // POST /devices/:serial/panels — expand/collapse panels
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/panels',
    async (request, reply) => {
      const { action } = request.body as { action?: string };
      if (!action) return reply.status(400).send({ error: 'action is required (notifications/settings/collapse)' });
      const worker = workers.get(request.params.serial);
      if (!worker) return reply.status(404).send({ error: 'Device not found' });
      const typeMap: Record<string, string> = {
        notifications: 'expandNotifications',
        settings: 'expandSettings',
        collapse: 'collapsePanels',
      };
      const type = typeMap[action];
      if (!type) return reply.status(400).send({ error: 'Invalid action' });
      await worker.sendControl({ type });
      return reply.send({ message: `Panel action: ${action}` });
    }
  );

  // POST /devices/:serial/scrcpy-clipboard — set clipboard via scrcpy
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/scrcpy-clipboard',
    async (request, reply) => {
      const { text, paste } = request.body as { text?: string; paste?: boolean };
      if (text === undefined) return reply.status(400).send({ error: 'text is required' });
      const worker = workers.get(request.params.serial);
      if (!worker) return reply.status(404).send({ error: 'Device not found' });
      await worker.sendControl({ type: 'setClipboard', text, paste: paste ?? true });
      return reply.send({ message: 'Clipboard set' });
    }
  );

  // POST /devices/:serial/scrcpy-text — inject text via scrcpy (fast, Unicode support)
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/scrcpy-text',
    async (request, reply) => {
      const { text } = request.body as { text?: string };
      if (!text) return reply.status(400).send({ error: 'text is required' });
      const worker = workers.get(request.params.serial);
      if (!worker) return reply.status(404).send({ error: 'Device not found' });
      await worker.sendControl({ type: 'text', text });
      return reply.send({ message: 'Text injected' });
    }
  );

  // GET /devices/:serial/remote-debug/status
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/remote-debug/status',
    async (request, reply) => {
      const status = getRemoteDebugStatus(request.params.serial);
      return reply.send(status);
    }
  );

  // GET /devices/:serial/info — full on-demand read of device health
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/info',
    async (request, reply) => {
      return reply.send(await collectHealth(tracker, request.params.serial));
    }
  );

  // POST /devices/:serial/wifi — toggle WiFi
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/wifi',
    async (request, reply) => {
      const { enabled } = request.body as { enabled: boolean };
      await executeShell(tracker, request.params.serial, `svc wifi ${enabled ? 'enable' : 'disable'}`);
      return reply.send({ message: `WiFi ${enabled ? 'enabled' : 'disabled'}` });
    }
  );

  // POST /devices/:serial/bluetooth — toggle Bluetooth
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/bluetooth',
    async (request, reply) => {
      const { enabled } = request.body as { enabled: boolean };
      await executeShell(tracker, request.params.serial, `svc bluetooth ${enabled ? 'enable' : 'disable'}`);
      return reply.send({ message: `Bluetooth ${enabled ? 'enabled' : 'disabled'}` });
    }
  );

  // GET /devices/:serial/files?path=/sdcard — list files
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/files',
    async (request, reply) => {
      const query = request.query as { path?: string };
      const dirPath = query.path || '/sdcard';
      // `ls -laL`: -L follows symlinks. Without it `/sdcard` (a link to
      // `/storage/self/primary`) showed the link itself instead of its contents,
      // and linked directories weren't clickable. With -L the target is listed
      // and its type shown, so a linked directory looks and behaves like a directory.
      const output = await executeShell(tracker, request.params.serial, `ls -laL "${dirPath}" 2>/dev/null`);
      // Format: perms links owner group size date time name...
      const files = output.split('\n')
        .filter(l => l.trim() && !l.startsWith('total'))
        .map(line => {
          const parts = line.trim().split(/\s+/);
          if (parts.length < 8) return null;
          const perms = parts[0];
          const size = parseInt(parts[4], 10) || 0;
          // Toybox `ls` over adbkit (no PTY) escapes spaces and backslashes
          // C-style (space → "\ "). We reverse that — otherwise the name and
          // download path would carry a backslash that isn't in the file, and
          // `adb pull` wouldn't find it ("file not available").
          const name = parts.slice(7).join(' ').replace(/\\(.)/g, '$1');
          if (name === '.' || name === '..') return null;
          return {
            name,
            isDirectory: perms.startsWith('d'),
            isLink: perms.startsWith('l'),
            size,
            permissions: perms,
          };
        })
        .filter(Boolean);
      return reply.send({ path: dirPath, files });
    }
  );

  // GET /devices/:serial/files/pull?path=/sdcard/file.txt — download file from device
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/files/pull',
    async (request, reply) => {
      const query = request.query as { path?: string };
      if (!query.path) return reply.status(400).send({ error: 'path is required' });
      // Absolute only: a path starting with `-` would be read by adb as an option.
      if (!query.path.startsWith('/')) return reply.status(400).send({ error: 'path must be absolute' });

      const tmpPath = path.join(os.tmpdir(), `mdf-pull-${Date.now()}-${path.basename(query.path)}`);
      try {
        adb(request.params.serial, 'pull', query.path, tmpPath);
        const stream = fs.createReadStream(tmpPath);
        reply.header('Content-Disposition', `attachment; filename="${path.basename(query.path)}"`);
        return reply.send(stream);
      } catch {
        return reply.status(404).send({ error: 'File not found or access denied' });
      }
    }
  );

  // POST /devices/:serial/files/push — upload file to device
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/files/push',
    async (request, reply) => {
      const query = request.query as { path?: string };
      if (!query.path) return reply.status(400).send({ error: 'path query param is required' });
      if (!query.path.startsWith('/')) return reply.status(400).send({ error: 'path must be absolute' });

      const file = await request.file();
      if (!file) return reply.status(400).send({ error: 'File is required' });

      // basename: an uploaded name like `../../x` must not escape the temp dir.
      const filename = path.basename(file.filename);
      const tmpPath = path.join(os.tmpdir(), `mdf-push-${Date.now()}-${filename}`);
      const writeStream = fs.createWriteStream(tmpPath);
      await new Promise<void>((resolve, reject) => {
        file.file.pipe(writeStream);
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
      });

      try {
        adb(request.params.serial, 'push', tmpPath, `${query.path}/${filename}`);
        return reply.send({ message: `Uploaded ${filename}` });
      } catch {
        return reply.status(500).send({ error: 'Failed to push file' });
      } finally {
        fs.unlinkSync(tmpPath);
      }
    }
  );

  // DELETE /devices/:serial/files?path=/sdcard/file.txt — delete file
  app.delete<{ Params: { serial: string } }>(
    '/devices/:serial/files',
    async (request, reply) => {
      const { path: filePath } = request.body as { path?: string };
      if (!filePath) return reply.status(400).send({ error: 'path is required' });
      await executeShell(tracker, request.params.serial, `rm -rf ${shellQuote(filePath)}`);
      return reply.send({ message: `Deleted ${filePath}` });
    }
  );

  // GET /devices/:serial/forward — list active port forwards
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/forward',
    async (request, reply) => {
      const device = tracker.getAdbClient().getDevice(request.params.serial);
      const forwards = await device.listForwards();
      return reply.send({ forwards });
    }
  );

  // POST /devices/:serial/forward — create port forward (PC → device)
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/forward',
    async (request, reply) => {
      const { local, remote } = request.body as { local?: string; remote?: string };
      if (!local || !remote) {
        return reply.status(400).send({ error: 'local and remote are required (e.g. "tcp:8080")' });
      }
      if (!isHostSpec(local) || !isDeviceSpec(remote)) {
        return reply.status(400).send({ error: 'local must be tcp:<port> outside the farm\'s own ports; remote tcp:<port>, localabstract:<name> or jdwp:<pid>' });
      }
      const device = tracker.getAdbClient().getDevice(request.params.serial);
      await device.forward(local, remote);
      return reply.send({ message: `Forward created: ${local} → ${remote}` });
    }
  );

  // DELETE /devices/:serial/forward — remove port forward
  app.delete<{ Params: { serial: string } }>(
    '/devices/:serial/forward',
    async (request, reply) => {
      const { local } = request.body as { local?: string };
      if (!local) {
        return reply.status(400).send({ error: 'local is required (e.g. "tcp:8080")' });
      }
      if (!isHostSpec(local)) return reply.status(400).send({ error: 'local must be tcp:<port>' });
      adb(request.params.serial, 'forward', '--remove', local);
      return reply.send({ message: `Forward removed: ${local}` });
    }
  );

  // GET /devices/:serial/reverse — list active reverse forwards
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/reverse',
    async (request, reply) => {
      const device = tracker.getAdbClient().getDevice(request.params.serial);
      const reverses = await device.listReverses();
      return reply.send({ reverses });
    }
  );

  // POST /devices/:serial/reverse — create reverse forward (device → PC)
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/reverse',
    async (request, reply) => {
      const { remote, local } = request.body as { remote?: string; local?: string };
      if (!remote || !local) {
        return reply.status(400).send({ error: 'remote and local are required (e.g. "tcp:8080")' });
      }
      // local is a port on THIS machine the phone gets to reach: never the adb
      // server, the database or the farm's own login-less services.
      if (!isDeviceSpec(remote) || !isHostSpec(local)) {
        return reply.status(400).send({ error: 'remote must be tcp:<port> or localabstract:<name>; local tcp:<port> outside the farm\'s own ports' });
      }
      const device = tracker.getAdbClient().getDevice(request.params.serial);
      await device.reverse(remote, local);
      return reply.send({ message: `Reverse created: device:${remote} → ${local}` });
    }
  );

  // DELETE /devices/:serial/reverse — remove reverse forward
  app.delete<{ Params: { serial: string } }>(
    '/devices/:serial/reverse',
    async (request, reply) => {
      const { remote } = request.body as { remote?: string };
      if (!remote) {
        return reply.status(400).send({ error: 'remote is required (e.g. "tcp:8080")' });
      }
      if (!isDeviceSpec(remote)) return reply.status(400).send({ error: 'remote must be tcp:<port> or localabstract:<name>' });
      adb(request.params.serial, 'reverse', '--remove', remote);
      return reply.send({ message: `Reverse removed: ${remote}` });
    }
  );

  /**
   * Provider health for the supervisor.
   *
   * A 503 when the phones go silent is deliberate: the supervisor restarts
   * anything that doesn't answer 200, and a live process with dead phone
   * threads is, to the farm, the same as a dead process.
   */
  app.get('/healthz', async (_request, reply) => {
    const ages = new Map(
      [...workers.entries()].map(([serial, worker]) => [serial, worker.signalAge()])
    );
    const assessment = assessHealth(ages);

    return reply.status(assessment.status === 'ok' ? 200 : 503).send(assessment);
  });

  // GET /devices/:serial/apps — list installed apps
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/apps',
    async (request, reply) => {
      // `--show-versioncode` adds "versionCode:N" in a single command (no
      // 57× dumpsys). versionName requires dumpsys per app, so it's deliberately
      // left for later — the code is enough to identify the build in a report.
      const output = await executeShell(
        tracker,
        request.params.serial,
        `pm list packages -3 --show-versioncode 2>/dev/null | sort`
      );
      // "package:com.example.app versionCode:123" → name + code (code is optional
      // on older Androids that don't know the flag).
      const apps: string[] = [];
      const appVersions: Record<string, number> = {};
      for (const raw of output.split('\n')) {
        const line = raw.trim();
        if (!line.startsWith('package:')) continue;
        const rest = line.slice('package:'.length);
        const name = rest.split(/\s+/)[0];
        if (!name) continue;
        apps.push(name);
        const vc = rest.match(/versionCode:(\d+)/);
        if (vc) appVersions[name] = parseInt(vc[1], 10);
      }
      return reply.send({ apps, appVersions });
    }
  );

  // GET /devices/:serial/sms — recent SMS (for reading an OTP in a remote test).
  // `content query` has READ_SMS in the shell, without root; requires a SIM in the phone.
  app.get<{ Params: { serial: string }; Querystring: { limit?: string } }>(
    '/devices/:serial/sms',
    async (request, reply) => {
      const limit = Math.min(50, Math.max(1, parseInt(request.query.limit ?? '20', 10) || 20));
      // Projection with `body` LAST: the content can contain commas/newlines, so
      // we take everything after "body=" to the end of the row. Sort by date descending.
      const output = await executeShell(
        tracker,
        request.params.serial,
        `content query --uri content://sms/inbox --projection date:address:body --sort "date DESC" 2>/dev/null`
      );
      const messages: { address: string; body: string; date: number }[] = [];
      // Rows start with "Row: N "; an SMS body can be multi-line, so we split on
      // that marker rather than on plain newlines.
      for (const chunk of output.split(/(?:^|\n)Row: \d+ /).slice(1)) {
        const date = chunk.match(/\bdate=(\d+)/);
        const address = chunk.match(/\baddress=([^,]*)/);
        const body = chunk.match(/\bbody=([\s\S]*)$/);
        messages.push({
          address: (address?.[1] ?? '').trim(),
          body: (body?.[1] ?? '').trim(),
          date: date ? parseInt(date[1], 10) : 0,
        });
        if (messages.length >= limit) break;
      }
      return reply.send({ messages });
    }
  );

  // POST /devices/:serial/launch — launch app by package name
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/launch',
    async (request, reply) => {
      const { packageName } = request.body as { packageName?: string };
      if (!packageName) {
        return reply.status(400).send({ error: 'packageName is required' });
      }
      // Get launcher activity
      const dumpOutput = await executeShell(
        tracker,
        request.params.serial,
        `cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${packageName} 2>/dev/null || dumpsys package ${packageName} | grep -A1 "android.intent.action.MAIN" | grep -oE '[a-zA-Z0-9_.]+/[a-zA-Z0-9_.]+' | head -1`
      );
      const lines = dumpOutput.trim().split('\n').filter(Boolean);
      const activity = lines[lines.length - 1]?.trim();

      if (activity && activity.includes('/')) {
        await executeShell(
          tracker,
          request.params.serial,
          `am start -n ${activity}`
        );
      } else {
        // Fallback: monkey launch
        await executeShell(
          tracker,
          request.params.serial,
          `monkey -p ${packageName} -c android.intent.category.LAUNCHER 1`
        );
      }
      return reply.send({ message: `Launched ${packageName}` });
    }
  );

  // POST /devices/:serial/uninstall — uninstall app
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/uninstall',
    async (request, reply) => {
      const { packageName } = request.body as { packageName?: string };
      if (!packageName) {
        return reply.status(400).send({ error: 'packageName is required' });
      }
      await executeShell(tracker, request.params.serial, `pm uninstall ${packageName}`);
      return reply.send({ message: `Uninstalled ${packageName}` });
    }
  );

  /**
   * GET /devices/:serial/presentation — what the preview can't convey.
   *
   * The screen's shape (rounded corners, camera cutout) and color transforms
   * applied by the display. A separate route rather than a field in
   * `/accessibility`, so the whole thing can be turned off in one place — see
   * `android/screen-presentation.ts`.
   */
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/presentation',
    async (request, reply) => {
      return reply.send(await readPresentation(tracker, request.params.serial));
    }
  );

  // GET /devices/:serial/accessibility — get current accessibility settings
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/accessibility',
    async (request, reply) => {
      const serial = request.params.serial;
      const [fontScale, densityRaw, colorInversion, highContrast, animatorScale, daltonizer, daltonizerEnabled, nightMode, talkbackRaw, a11yEnabled, autoRotate, extra] = await Promise.all([
        executeShell(tracker, serial, 'settings get system font_scale'),
        executeShell(tracker, serial, 'wm density'),
        executeShell(tracker, serial, 'settings get secure accessibility_display_inversion_enabled'),
        executeShell(tracker, serial, 'settings get secure high_text_contrast_enabled'),
        executeShell(tracker, serial, 'settings get global animator_duration_scale'),
        executeShell(tracker, serial, 'settings get secure accessibility_display_daltonizer'),
        executeShell(tracker, serial, 'settings get secure accessibility_display_daltonizer_enabled'),
        executeShell(tracker, serial, 'cmd uimode night'),
        executeShell(tracker, serial, 'settings get secure enabled_accessibility_services'),
        executeShell(tracker, serial, 'settings get secure accessibility_enabled'),
        executeShell(tracker, serial, 'settings get system accelerometer_rotation'),
        // The seven remaining settings in a single call — see
        // `android/accessibility.ts`.
        executeShell(tracker, serial, EXTRA_SETTINGS_CMD),
      ]);

      const density = parseDensity(densityRaw);

      return reply.send({
        ...parseExtra(extra),
        fontScale: parseFloat(fontScale.trim()) || 1.0,
        // The effective density, with the factory one alongside — the UI uses it
        // to compute display sizes and to tell whether an override is in effect.
        density: density.overridden ?? density.physical,
        physicalDensity: density.physical,
        densityOverridden: density.overridden !== null,
        colorInversion: colorInversion.trim() === '1',
        highContrast: highContrast.trim() === '1',
        animationsDisabled: parseFloat(animatorScale.trim()) === 0,
        daltonizer: daltonizerEnabled.trim() === '1' ? parseInt(daltonizer.trim()) || 0 : -1,
        darkMode: nightMode.trim().includes('yes'),
        // Mere presence on the list doesn't mean the reader is running — accessibility
        // must also be enabled.
        talkback: isTalkbackRunning(talkbackRaw, a11yEnabled),
        // Rotating the screen disables auto-rotate, so it has to be restored with
        // the rest of the settings when the device is released.
        autoRotate: autoRotate.trim() === '1',
      });
    }
  );

  /**
   * The foreground app's package — the audit should target what's on top, not
   * whatever window happens to hold focus. `mResumedActivity` is the resumed
   * activity (the app on top); when it's absent we fall back to `mCurrentFocus`.
   * We take the `package/` segment from `ActivityRecord{… u0 pkg/.Activity …}`.
   */
  async function foregroundPackage(serial: string): Promise<string | null> {
    const extract = (s: string): string | null => {
      const m = s.match(/\bu\d+\s+([A-Za-z][A-Za-z0-9_.]+)\//);
      return m ? m[1] : null;
    };
    try {
      const a = await executeShell(tracker, serial, 'dumpsys activity activities | grep mResumedActivity');
      const p = extract(a);
      if (p) return p;
    } catch {
      // missing/too little — try via the focused window
    }
    try {
      return extract(await executeShell(tracker, serial, 'dumpsys window | grep mCurrentFocus'));
    } catch {
      return null;
    }
  }

  /**
   * The tree to audit — aimed at the foreground app's window via the daemon.
   *
   * The daemon (UiAutomation) can pick a specific package's window from
   * `getWindows()`; the lazy `uiautomator dump` only dumps the active window,
   * which made the audit catch a background app (and additionally opened a second
   * UiAutomation connection alongside the daemon). When the daemon is present we
   * target by package; when it didn't load, we fall back to the lazy dump so the
   * audit still works the old way.
   */
  async function treeForAudit(serial: string, pkg: string | null): Promise<string> {
    return readUiTree(
      {
        daemonRunning: () => isDaemonRunning(serial),
        daemonDump: (target) => daemonDumpTree(serial, target),
        lazyDump: () => executeShell(tracker, serial, lazyDumpCommand('/data/local/tmp/a11y.xml')),
      },
      pkg
    );
  }

  /** A tree that couldn't be read is a 503 with a reason, not a 500 or an empty audit. */
  function sendUiTreeError(reply: FastifyReply, err: unknown) {
    if (err instanceof UiTreeUnavailable) {
      return reply.status(503).send({ error: err.message, code: err.code });
    }
    throw err;
  }

  /**
   * Ensures a daemon for the duration of the audit and cleans up if we were the
   * ones who started it — without this, an audit with recording off would leave a
   * dangling UiAutomation connection. If the daemon was already running
   * (recording), we leave it alone.
   */
  async function withDaemon<T>(
    serial: string,
    fn: (hasDaemon: boolean, pkg: string | null) => Promise<T>
  ): Promise<T> {
    const pkg = await foregroundPackage(serial);
    // "Already there" includes a daemon still starting for the action log: we wait
    // for it (startDaemon resolves when ready) and must not stop it afterwards.
    const wasBefore = daemonOwned(serial);
    const hasDaemon = await startDaemon(serial).catch(() => false);
    try {
      return await fn(hasDaemon, pkg);
    } finally {
      if (!wasBefore && hasDaemon && !daemonKept(serial)) stopDaemon(serial);
    }
  }

  /**
   * GET /devices/:serial/a11y-audit — an automatic screen check.
   *
   * We take the tree and the screenshot at the same instant, otherwise we'd
   * compute contrast from an image the element bounds no longer match. The
   * screenshot is optional: without it the audit simply skips contrast rather
   * than refusing everything else. We aim the tree at the foreground app's window.
   */
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/a11y-audit',
    async (request, reply) => {
      const serial = request.params.serial;
      let collected;
      try {
        collected = await withDaemon(serial, async (_hasDaemon, pkg) => {
          const [xml, capture, densityOutput] = await Promise.all([
            treeForAudit(serial, pkg),
            takeScreenshot(serial).catch(() => null),
            executeShell(tracker, serial, 'wm density'),
          ]);
          return { xml, capture, densityOutput, pkg };
        });
      } catch (err) {
        return sendUiTreeError(reply, err);
      }
      const { xml, capture, densityOutput, pkg } = collected;

      const density = parseDensity(densityOutput);
      const image = capture ? decodePng(capture) : null;
      const result = audit({
        nodes: parseTree(xml),
        density: density.overridden ?? density.physical,
        image: image,
      });

      /*
        The screenshot comes back with the results, not as a separate request.

        Violation outlines only make sense on THIS image — one fetched a moment
        later would show a different screen and the boxes would land next to the
        things they refer to. Hence base64 in the response: one request, one instant.
      */
      return reply.send({
        ...result,
        pkg,
        screenshot: capture ? capture.toString('base64') : null,
        imageWidth: image?.width ?? null,
        imageHeight: image?.height ?? null,
      });
    }
  );

  /**
   * POST /devices/:serial/a11y-audit/scale — the same screen at 200% font size.
   *
   * A check neither a Play report nor CI tests will do: they measure one pass in
   * the default configuration, whereas most barriers in financial apps only show
   * up with enlarged text — a label doesn't fit in a button, content runs off the
   * screen, neighboring elements start to overlap.
   *
   * We always restore the font, even if something fails along the way: a phone
   * left at 200% would be a puzzle for the next person, and a false result for the
   * same person's next audit.
   */
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/a11y-audit/scale',
    async (request, reply) => {
      const serial = request.params.serial;
      const MAGNIFICATION = 2.0;
      const REBUILD_WAIT_MS = 2500;

      let response;
      try {
        response = await withDaemon(serial, async (_hasDaemon, pkg) => {
          const collected = async () => {
            const [xml, capture, densityOutput] = await Promise.all([
              treeForAudit(serial, pkg),
              takeScreenshot(serial).catch(() => null),
              executeShell(tracker, serial, 'wm density'),
            ]);
            const density = parseDensity(densityOutput);
            const image = capture ? decodePng(capture) : null;
            return {
              result: audit({
                nodes: parseTree(xml),
                density: density.overridden ?? density.physical,
                image: image,
              }),
              capture,
              image,
            };
          };

          const initialScale = parseFloat(
            (await executeShell(tracker, serial, 'settings get system font_scale')).trim()
          ) || 1.0;

          const before = await collected();
          let po = before;
          try {
            await executeShell(tracker, serial, `settings put system font_scale ${MAGNIFICATION}`);
            await new Promise((r) => setTimeout(r, REBUILD_WAIT_MS));
            po = await collected();
          } finally {
            await executeShell(tracker, serial, `settings put system font_scale ${initialScale}`);
          }

          return {
            scaleBefore: initialScale,
            scaleAfter: MAGNIFICATION,
            pkg,
            before: before.result,
            after: po.result,
            new: auditDiff(before.result, po.result),
            screenshot: po.capture ? po.capture.toString('base64') : null,
            imageWidth: po.image?.width ?? null,
            imageHeight: po.image?.height ?? null,
          };
        });
      } catch (err) {
        return sendUiTreeError(reply, err);
      }

      return reply.send(response);
    }
  );

  // POST /devices/:serial/accessibility — set accessibility setting
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/accessibility',
    async (request, reply) => {
      const serial = request.params.serial;
      const body = request.body as Record<string, any>;

      const commands: string[] = [];
      // We report back to the UI what we picked on our own — the user should know
      // we changed their speech engine, not just toggled the screen reader.
      let ttsEngineSet: string | null = null;
      let ttsMissing = false;

      if (body.fontScale !== undefined) {
        commands.push(`settings put system font_scale ${body.fontScale}`);
      }
      if (body.density !== undefined) {
        commands.push(`wm density ${body.density}`);
      }
      if (body.resetDensity || body.densityOverridden === false) {
        commands.push('wm density reset');
      }
      commands.push(...extraSettingsCommands(body));
      if (body.colorInversion !== undefined) {
        commands.push(`settings put secure accessibility_display_inversion_enabled ${body.colorInversion ? 1 : 0}`);
      }
      if (body.highContrast !== undefined) {
        commands.push(`settings put secure high_text_contrast_enabled ${body.highContrast ? 1 : 0}`);
      }
      if (body.animationsDisabled !== undefined) {
        const scale = body.animationsDisabled ? '0' : '1';
        commands.push(`settings put global window_animation_scale ${scale}`);
        commands.push(`settings put global transition_animation_scale ${scale}`);
        commands.push(`settings put global animator_duration_scale ${scale}`);
      }
      if (body.daltonizer !== undefined) {
        if (body.daltonizer === -1) {
          commands.push('settings put secure accessibility_display_daltonizer_enabled 0');
        } else {
          commands.push('settings put secure accessibility_display_daltonizer_enabled 1');
          commands.push(`settings put secure accessibility_display_daltonizer ${body.daltonizer}`);
        }
      }
      if (body.darkMode !== undefined) {
        commands.push(`cmd uimode night ${body.darkMode ? 'yes' : 'no'}`);
      }
      if (body.autoRotate !== undefined) {
        commands.push(
          `settings put system accelerometer_rotation ${body.autoRotate ? 1 : 0}`
        );
      }
      if (body.talkback !== undefined) {
        // The service name can't be hard-coded: Samsungs have the manufacturer's
        // variant, other phones the Google one. A value pointing to a package
        // that doesn't exist is accepted without error and does nothing.
        const services = await executeShell(tracker, serial, QUERY_SERVICES_CMD).catch(() => '');
        const talkback = talkbackServiceOrFallback(services);

        const present = await executeShell(
          tracker,
          serial,
          'settings get secure enabled_accessibility_services'
        ).catch(() => 'null');

        const list = nextEnabledServices(present, talkback, body.talkback);
        commands.push(`settings put secure enabled_accessibility_services ${list}`);
        // Without this the list is saved but no service starts.
        commands.push(
          `settings put secure accessibility_enabled ${list === 'null' ? 0 : 1}`
        );

        // A screen reader without a speech engine takes over touch and stays
        // silent — the phone then looks frozen. Fresh devices may have no default
        // engine selected even though one is installed.
        if (body.talkback) {
          const engine = await executeShell(
            tracker,
            serial,
            'settings get secure tts_default_synth'
          ).catch(() => 'null');

          if (needsTtsEngine(engine)) {
            const available = await executeShell(tracker, serial, QUERY_TTS_CMD).catch(() => '');
            const selectedId = pickTtsEngine(available);
            if (selectedId) {
              commands.push(`settings put secure tts_default_synth ${selectedId}`);
              ttsEngineSet = selectedId;
            } else {
              ttsMissing = true;
            }
          }
        }
      }

      for (const cmd of commands) {
        await executeShell(tracker, serial, cmd);
      }

      // The screen-state cache now describes the past. Without this the preview
      // would wait for it to expire, even though we know exactly what just changed.
      forgetPresentation(serial);

      return reply.send({
        message: 'Settings applied',
        commands: commands.length,
        ...(ttsEngineSet ? { ttsEngineSet } : {}),
        ...(ttsMissing ? { ttsMissing } : {}),
      });
    }
  );

  // GET /devices/:serial/accessibility/dump — the UI tree, through the same reader
  // as the audit, so it works alongside the action log's daemon.
  app.get<{ Params: { serial: string } }>(
    '/devices/:serial/accessibility/dump',
    async (request, reply) => {
      const serial = request.params.serial;
      try {
        const xml = await withDaemon(serial, (_hasDaemon, pkg) => treeForAudit(serial, pkg));
        return reply.send({ xml });
      } catch (err) {
        return sendUiTreeError(reply, err);
      }
    }
  );

  // POST /devices/:serial/record/start — start screen recording
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/record/start',
    async (request, reply) => {
      const serial = request.params.serial;
      const { maxDuration, resolution, showTouches } =
        (request.body as { maxDuration?: number; resolution?: string; showTouches?: boolean }) || {};

      // The limit is the smaller of two values: what the phone allows and what
      // the farm set. Exceeding the first ends in an error and no file, so we clamp
      // here rather than rely on luck.
      const deviceMax = await maxRecordingSeconds(serial);
      const duration = Math.max(1, Math.min(maxDuration || deviceMax, deviceMax));

      // Size from the phone's real aspect ratio (see `recordingSize`) — a fixed
      // 480x854 distorted tall screens. Bitrate 1.5 Mbps: it, not the size,
      // determines the file size, and for UI at 480p it's plenty.
      const size = resolution || (await recordingSize(serial));
      const { spawn } = await import('node:child_process');
      const filePath = `/data/local/tmp/mdf-record-${Date.now()}.mp4`;
      const argSize = size ? `--size ${size} ` : '';
      // Taps drawn by Android itself, so they end up in the clip (see
      // `showTouchesOnCommand`). Off only on request; a failure here costs the
      // dots, not the recording.
      const touches = showTouches !== false;
      if (touches) {
        await executeShell(tracker, serial, showTouchesOnCommand()).catch((err) =>
          logger.warn({ err, serial }, 'Could not turn on show_touches for the recording')
        );
      }
      const proc = spawn('adb', ['-s', serial, 'shell', `screenrecord ${argSize}--bit-rate 1500000 --time-limit ${duration} ${filePath}`], {
        stdio: 'ignore',
      });
      // Also when `screenrecord` hits its time limit with nobody pressing stop.
      if (touches) {
        proc.on('exit', () => {
          executeShell(tracker, serial, showTouchesRestoreCommand()).catch(() => undefined);
        });
      }
      // Store recording state
      const worker = workers.get(serial);
      if (worker) {
        (worker as any)._recordingProc = proc;
        (worker as any)._recordingPath = filePath;
      }
      return reply.send({
        message: 'Recording started',
        filePath,
        maxDuration: duration,
        deviceMax,
        resolution: size ?? 'native',
        showTouches: touches,
      });
    }
  );

  // POST /devices/:serial/record/stop — stop recording and return file
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/record/stop',
    async (request, reply) => {
      const serial = request.params.serial;
      const worker = workers.get(serial);
      const proc = (worker as any)?._recordingProc;
      const filePath = (worker as any)?._recordingPath;

      if (!filePath) {
        return reply.status(400).send({ error: 'No recording in progress' });
      }

      // Stop recording
      if (proc && !proc.killed) {
        await executeShell(tracker, serial, 'pkill -2 screenrecord');
        // Wait for file to finalize
        await new Promise(r => setTimeout(r, 2000));
      }
      await executeShell(tracker, serial, showTouchesRestoreCommand()).catch(() => undefined);

      // Pull file from device
      const localPath = path.join(os.tmpdir(), `mdf-record-${serial}-${Date.now()}.mp4`);
      try {
        adb(serial, 'pull', filePath, localPath);
        adb(serial, 'shell', 'rm', shellQuote(filePath));
      } catch {
        return reply.status(500).send({ error: 'Failed to retrieve recording' });
      }

      // Clean state
      (worker as any)._recordingProc = null;
      (worker as any)._recordingPath = null;

      // Send file
      const fileStream = fs.createReadStream(localPath);
      // The copy on the provider's disk is only needed while sending it back;
      // without this every recording would leave a file behind in /tmp.
      fileStream.on('close', () => fs.promises.unlink(localPath).catch(() => undefined));
      reply.header('Content-Type', 'video/mp4');
      reply.header('Content-Disposition', `attachment; filename="recording-${serial}.mp4"`);
      return reply.send(fileStream);
    }
  );

  // Key codes endpoint — send Android keycode
  app.post<{ Params: { serial: string } }>(
    '/devices/:serial/keyevent',
    async (request, reply) => {
      const { keycode } = request.body as { keycode: number };
      if (keycode === undefined) {
        return reply.status(400).send({ error: 'keycode is required' });
      }
      await executeShell(tracker, request.params.serial, `input keyevent ${keycode}`);
      // Action log: keys (Enter, Backspace, arrows) also go through this route.
      recordAction(request.params.serial, { type: 'key', keyCode: keycode, action: 'down' });
      return reply.send({ message: 'Key event sent' });
    }
  );

  // `localhost` = both 127.0.0.1 and ::1, so the server's `http://localhost:28003` works either way.
  await app.listen({ port, host: 'localhost' });
  logger.info({ port }, 'Provider API started');

  return app;
}

/** Parse Android 'service call clipboard' output to extract text */
function parseClipboardOutput(raw: string): string {
  // Output format: Result: Parcel(00000000 00000001 00000001 00000005 0068006f ...)
  // Extract hex pairs and convert to string
  const hexParts = raw.match(/[0-9a-f]{8}/g);
  if (!hexParts || hexParts.length < 4) return '';
  // A Parcel starting with a negative number is a serialized EXCEPTION, not the
  // clipboard — blindly decoding it produced garbage. In that case we return empty.
  if ((parseInt(hexParts[0], 16) | 0) < 0) return '';

  let text = '';
  // Skip first 4 values (header), then read UTF-16 chars
  for (let i = 4; i < hexParts.length; i++) {
    const val = parseInt(hexParts[i], 16);
    const c1 = val & 0xffff;
    const c2 = (val >> 16) & 0xffff;
    if (c1 > 0 && c1 < 0xffff) text += String.fromCharCode(c1);
    if (c2 > 0 && c2 < 0xffff) text += String.fromCharCode(c2);
  }
  return text;
}
