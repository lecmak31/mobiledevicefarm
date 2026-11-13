import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createHttpServer, type Server as HttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { serveDevtoolsFrontend } from './android/devtools-frontend.js';
import { readFileSync } from 'node:fs';
import pino from 'pino';
import { Redis } from 'ioredis';
import { config } from './config.js';
import { buildStreamUrl, externalAddress } from './addresses.js';
import type { DeviceTracker, DeviceProperties } from './tracker.js';
import { attachDevtools, closeDevtools, devtoolsAcceptsTicket, sweepDevtoolsForwards } from './android/webview-inspect.js';
import {
  startScrcpy,
  encodeTouchEvent,
  encodeKeyEvent,
  encodeInjectText,
  encodeScrollEvent,
  encodeExpandNotificationPanel,
  encodeExpandSettingsPanel,
  encodeCollapsePanels,
  encodeSetClipboard,
  encodeGetClipboard,
  encodeSetScreenPowerMode,
  encodeRotateDevice,
  encodeResetVideo,
} from './android/scrcpy.js';
import type { ScrcpySession } from './android/scrcpy.js';
import { ScrcpyStreamParser, PACKET_CONFIG, PACKET_KEYFRAME, PACKET_AUDIO } from './android/scrcpy-stream-parser.js';
import type { ScrcpySession as ScrcpySessionSize } from './android/scrcpy-stream-parser.js';
import { collectHealth, toSummary } from './android/health.js';
import { collectSim } from './android/sim.js';
import { executeShell } from './android/shell.js';
import { buildInfo } from './build-info.js';
import type { HealthSummary } from './android/health.js';

/** How often to read device health (the heartbeat fires every 5s). */
/**
 * Stream certificate — the same one the server uses.
 *
 * Both files or neither: a cert without a key is config that looks enabled
 * but doesn't actually work.
 */
function tlsOptions(): { key: Buffer; cert: Buffer } | null {
  if (!config.TLS_CERT && !config.TLS_KEY) return null;
  if (!config.TLS_CERT || !config.TLS_KEY) {
    throw new Error('TLS_CERT and TLS_KEY must be provided together or not at all');
  }
  return { key: readFileSync(config.TLS_KEY), cert: readFileSync(config.TLS_CERT) };
}

const HEALTH_INTERVAL_MS = 60_000;

/** After this many ms a cached frame stops being a trustworthy image. */
const STALE_FRAME_MS = 2_000;

/** How long to keep the stream alive after the last viewer leaves. */
const STREAM_IDLE_MS = 120_000;
import { stopRemoteDebug, consumeBridgeActivity } from './android/remote-debug.js';
import { killOrphanedCaptures } from './android/logcat-capture.js';
import { removeStaleForwards } from './android/scrcpy.js';
import { recordAction } from './recording/registry.js';
import type { ScrcpyPacket } from './android/scrcpy-stream-parser.js';

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
});

export interface DeviceWorkerOptions {
  serial: string;
  wsPort: number;
  tracker: DeviceTracker;
  redis: Redis;
}

export class DeviceWorker {
  readonly serial: string;
  private wsPort: number;
  private wss: WebSocketServer | null = null;
  /** The port's HTTP(S) server (TLS when a cert is configured); the WebSocketServer rides it. */
  private tlsServer: HttpServer | null = null;
  private tracker: DeviceTracker;
  private redis: Redis;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  /** Whether anyone touched the viewer screen since the last heartbeat. */
  private hadInput = false;
  /**
   * When this phone last signaled.
   *
   * The provider process can keep answering `/healthz` long after the phone
   * threads have gone silent — as happened after the machine slept. Checking
   * "is the process alive" misses that; checking "did any phone signal" catches
   * it, so the worker must remember this moment.
   */
  private lastSignal = Date.now();

  /** Milliseconds since this phone's last successful heartbeat. */
  signalAge(): number {
    return Date.now() - this.lastSignal;
  }
  /**
   * Last read device health. The heartbeat fires every 5s, but a read is seven
   * `adb shell` commands — running them that often would load the phone for no
   * reason. We read less often and attach the cached value to each heartbeat.
   */
  private health: HealthSummary | null = null;
  private healthCollectedAt = 0;
  /**
   * Whether health is waiting to be sent. We attach it to the heartbeat only
   * once, after a fresh read — otherwise the server would overwrite the same
   * values every 5 seconds, twelve times more often than they change.
   */
  private healthPending = false;
  private properties: DeviceProperties | null = null;
  /**
   * How many times we've tried to backfill missing properties.
   *
   * Properties are read once on connect; if `wm size`/`getprop` failed then on
   * a busy phone, the field (resolution, Android version, SDK) stays null
   * forever, because the heartbeat sends the cached value. We backfill the gaps
   * over a few heartbeats, then give up — a phone that still won't return a
   * field after a dozen seconds simply doesn't have it.
   */
  private attemptExtras = 0;
  private clients = new Set<WebSocket>();
  private scrcpySession: ScrcpySession | null = null;
  /** Buffer for messages FROM the device on the control socket (e.g. clipboard). */
  private messageBuffer: Buffer = Buffer.alloc(0);
  /** Callbacks waiting for a getClipboard reply (DEVICE_CLIPBOARD). */
  private pendingClipboard: ((text: string) => void)[] = [];
  /**
   * Last clipboard captured from scrcpy autosync. On Samsung/Android 16
   * `service call` and GET_CLIPBOARD don't return the background clipboard, but
   * scrcpy PUSHes DEVICE_CLIPBOARD on every clipboard CHANGE — that's the value
   * we keep here.
   */
  private lastClipboard: string | null = null;
  private streamParser: ScrcpyStreamParser | null = null;
  private audioParser: ScrcpyStreamParser | null = null;
  private lastConfigPacket: Buffer | null = null;
  private lastKeyframePacket: Buffer | null = null;
  /**
   * When the last keyframe was cached.
   *
   * A frame from a few minutes ago shows the screen from before the previous
   * person left and looks like the current image — worse than a moment of blank
   * screen, because nothing signals you're looking at the past.
   */
  private lastKeyframeAt = 0;
  private streamStopTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: DeviceWorkerOptions) {
    this.serial = options.serial;
    this.wsPort = options.wsPort;
    this.tracker = options.tracker;
    this.redis = options.redis;
  }

  async start(): Promise<void> {
    logger.info({ serial: this.serial, wsPort: this.wsPort }, 'Starting device worker');

    // After an abrupt provider exit, `adb logcat` processes stay behind writing
    // to files no one will read. We clean up scrcpy the same way.
    killOrphanedCaptures(this.serial);

    // Forwards from sessions that didn't get to clean up — a leftover entry
    // points nowhere and only clutters the adb list.
    const deleted = removeStaleForwards(this.serial);
    if (deleted > 0) {
      logger.warn({ serial: this.serial, deleted }, 'Removed stale port forwards');
    }

    // Get device properties
    try {
      this.properties = await this.tracker.getDeviceProperties(this.serial);
      logger.info(
        {
          serial: this.serial,
          model: this.properties.model,
          manufacturer: this.properties.manufacturer,
          sdk: this.properties.sdkVersion,
        },
        'Device properties collected'
      );
    } catch (err) {
      logger.error({ err, serial: this.serial }, 'Failed to get device properties');
    }

    // DevTools forwards left by a previous provider process (adb keeps them).
    sweepDevtoolsForwards(this.serial);

    // Publish device online state to Redis
    await this.publishState('online');

    // Start WebSocket server
    /*
      With a cert the stream runs over `wss://`, because a page served over
      https may not open a plain `ws://` — the browser blocks it as mixed
      content. The port stays the same; only whether TLS sits in front of the
      WebSocket changes.
    */
    // Plain HTTP on the same port serves only the DevTools frontend
    // (`/devtools-ui/…`), so its socket to `/devtools/<ticket>` is same-origin.
    const onRequest = (req: IncomingMessage, res: ServerResponse) => {
      void serveDevtoolsFrontend(req, res).then((handled) => {
        if (!handled) res.writeHead(404).end();
      });
    };
    const tls = tlsOptions();
    this.tlsServer = tls ? createHttpsServer(tls, onRequest) : createHttpServer(onRequest);
    this.wss = new WebSocketServer({ server: this.tlsServer });
    this.tlsServer.listen(this.wsPort);

    this.wss.on('connection', async (ws, req) => {
      // Full Chrome DevTools rides this port too (the provider API is
      // localhost-only): `/devtools/<ticket>`, with its own ticket kind so a
      // preview ticket can't open a JS console on the phone, nor vice versa.
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path.startsWith('/devtools/')) {
        const ticket = decodeURIComponent(path.slice('/devtools/'.length));
        const granted =
          devtoolsAcceptsTicket(this.serial, ticket) ? this.serial : await this.consumeTicket(ticket, 'mdf:devtools-ticket:');
        if (granted !== this.serial) {
          logger.warn({ serial: this.serial, remote: req.socket.remoteAddress }, 'Rejected DevTools connection — no valid ticket');
          ws.close(1008, 'invalid ticket');
          return;
        }
        attachDevtools(this.serial, ws, ticket);
        return;
      }

      // The stream shows everything on the phone — including data typed by the
      // person using it. The port used to be open to anyone who knew it; now we
      // require a one-time ticket the server issues to whoever holds the device.
      const ticket = new URL(req.url ?? '/', 'http://localhost').searchParams.get(
        'ticket'
      );
      const allowedSerial = await this.consumeTicket(ticket);

      if (allowedSerial !== this.serial) {
        logger.warn(
          { serial: this.serial, remote: req.socket.remoteAddress },
          'Rejected stream connection — no valid ticket'
        );
        // 1008 = policy violation; the client gets an unambiguous reason.
        ws.close(1008, 'invalid ticket');
        return;
      }

      logger.info({ serial: this.serial }, 'Screen viewer connected');
      this.clients.add(ws);

      // Send device info + screen dimensions as first message
      ws.send(
        JSON.stringify({
          type: 'deviceInfo',
          screenWidth: this.scrcpySession?.screenWidth ?? this.properties?.displayWidth ?? 0,
          screenHeight: this.scrcpySession?.screenHeight ?? this.properties?.displayHeight ?? 0,
          ...this.properties,
        })
      );

      // The stream only starts now — the first viewer waits about two seconds,
      // but phones with no viewers cost nothing.
      if (this.streamStopTimer) {
        clearTimeout(this.streamStopTimer);
        this.streamStopTimer = null;
      }
      await this.ensureStream();

      if (ws.readyState === WebSocket.OPEN) {
        // Config (SPS/PPS) describes the encoding, not the content — it's
        // always current and the decoder won't start without it.
        if (this.lastConfigPacket) ws.send(this.lastConfigPacket);

        // Cached frame only if it's fresh. On a still screen the encoder sends
        // nothing new, so an old frame can hang around indefinitely and pose as
        // a live image.
        if (this.lastKeyframePacket && Date.now() - this.lastKeyframeAt <= STALE_FRAME_MS) {
          ws.send(this.lastKeyframePacket);
        }

        // We request a fresh frame anyway — it arrives in tens of milliseconds
        // and replaces what we showed from cache.
        this.scrcpySession?.controlSocket.write(encodeResetVideo());
      }

      // Handle input messages from browser (touch/key)
      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          this.handleInput(msg);
        } catch {
          // Binary data or invalid JSON — ignore
        }
      });

      ws.on('close', () => {
        this.clients.delete(ws);
        if (this.clients.size === 0) this.scheduleStreamStop();
        logger.info({ serial: this.serial }, 'Screen viewer disconnected');
      });

      ws.on('error', (err) => {
        logger.error({ err, serial: this.serial }, 'WebSocket client error');
        this.clients.delete(ws);
        if (this.clients.size === 0) this.scheduleStreamStop();
      });
    });

    this.wss.on('error', (err) => {
      logger.error({ err, serial: this.serial }, 'WebSocket server error');
    });

    // First read right away, so the device list isn't empty for a minute.
    void this.refreshHealth();

    // Start heartbeat
    this.heartbeatInterval = setInterval(async () => {
      await this.refreshHealth();
      await this.fillProperties();
      await this.publishHeartbeat();
    }, 5_000);

    logger.info(
      { serial: this.serial, wsPort: this.wsPort },
      'Device worker started'
    );
  }

  /** Max backfill attempts — we give up after this many (~50s at 5s each). */
  private static readonly MAX_EXTRAS = 10;

  /**
   * Backfills missing hardware properties.
   *
   * Fills ONLY gaps, never overwrites a good read with a new null — exactly
   * like the server on write. `marketName`/`abi` are left out of the
   * completeness check, because many phones lack them and we'd retry forever.
   */
  private async fillProperties(): Promise<void> {
    if (this.attemptExtras >= DeviceWorker.MAX_EXTRAS) return;
    const p = this.properties;
    const complete =
      p != null &&
      p.model != null &&
      p.osVersion != null &&
      p.sdkVersion != null &&
      p.displayWidth != null &&
      p.displayHeight != null;
    if (complete) return;

    this.attemptExtras++;
    try {
      const fresh = await this.tracker.getDeviceProperties(this.serial);
      if (!this.properties) {
        this.properties = fresh;
        return;
      }
      const q = this.properties;
      if (q.model == null && fresh.model != null) q.model = fresh.model;
      if (q.manufacturer == null && fresh.manufacturer != null) q.manufacturer = fresh.manufacturer;
      if (q.marketName == null && fresh.marketName != null) q.marketName = fresh.marketName;
      if (q.sdkVersion == null && fresh.sdkVersion != null) q.sdkVersion = fresh.sdkVersion;
      if (q.osVersion == null && fresh.osVersion != null) q.osVersion = fresh.osVersion;
      if (q.abi == null && fresh.abi != null) q.abi = fresh.abi;
      if (q.displayWidth == null && fresh.displayWidth != null) q.displayWidth = fresh.displayWidth;
      if (q.displayHeight == null && fresh.displayHeight != null) q.displayHeight = fresh.displayHeight;
      if (q.formFactor == null && fresh.formFactor != null) q.formFactor = fresh.formFactor;
    } catch {
      // We'll retry on the next heartbeat until we run out of attempts.
    }
  }


  /**
   * Starts the stream if it isn't already running.
   *
   * scrcpy doesn't start with the device, only on the first viewer. Measured on
   * this farm: a phone no one watches costs exactly as much as a watched one —
   * 2% of a core. With thirty phones that's 60% of a core spent on an image no
   * one watches, plus thirty phones encoding video around the clock.
   *
   * Concurrent calls await the same startup: two viewers arriving at once must
   * not start scrcpy twice.
   */
  private startingStream: Promise<boolean> | null = null;

  async ensureStream(): Promise<boolean> {
    if (this.scrcpySession) return true;
    if (this.startingStream) return this.startingStream;

    this.startingStream = (async () => {
    try {
        this.scrcpySession = await startScrcpy(this.tracker, this.serial, {
          maxSize: 800,
          bitRate: 2_000_000,
          maxFps: 30,
          audio: config.AUDIO_ENABLED,
        });
        logger.info(
          {
            serial: this.serial,
            width: this.scrcpySession.screenWidth,
            height: this.scrcpySession.screenHeight,
          },
          'scrcpy streaming started'
        );
      } catch (err) {
        logger.error({ err, serial: this.serial }, 'Failed to start scrcpy — streaming disabled');

        /**
         * Tell viewers there will be no image.
         *
         * Without this the browser stayed on a "waiting for frame" message
         * forever — which signals waiting, not failure. Someone looked at a
         * healthy phone in a healthy farm with no reason to retry.
         */
        for (const ws of this.clients) {
          if (ws.readyState !== WebSocket.OPEN) continue;
          ws.send(
            JSON.stringify({
              type: 'streamError',
              message: err instanceof Error ? err.message : String(err),
            })
          );
        }
      }


      if (!this.scrcpySession) return false;

      this.streamParser = new ScrcpyStreamParser();

      /**
       * Screen rotation changes the image size mid-stream.
       *
       * The size is used to map touch coordinates, so a stale one means taps
       * land off-target. New clients get `deviceInfo` anyway, but already
       * connected ones must receive the change separately.
       */
      this.streamParser.on('session', ({ width, height }: ScrcpySessionSize) => {
        if (!this.scrcpySession) return;
        if (this.scrcpySession.screenWidth === width && this.scrcpySession.screenHeight === height) {
          return;
        }

        logger.info(
          { serial: this.serial, width, height },
          'Image size changed mid-session'
        );
        this.scrcpySession.screenWidth = width;
        this.scrcpySession.screenHeight = height;

        // The previous keyframe has the old size — handing it to a new client
        // after rotation would give an image the decoder won't accept.
        this.lastConfigPacket = null;
        this.lastKeyframePacket = null;

        const msg = JSON.stringify({
          type: 'deviceInfo',
          screenWidth: width,
          screenHeight: height,
          ...this.properties,
        });
        for (const client of this.clients) {
          if (client.readyState === WebSocket.OPEN) client.send(msg);
        }
      });

      this.streamParser.on('packet', (packet: ScrcpyPacket) => {
        const wsMsg = ScrcpyStreamParser.buildWsMessage(packet);

        // Cache config and keyframe for new clients
        if (packet.type === PACKET_CONFIG) {
          this.lastConfigPacket = wsMsg;
        } else if (packet.type === PACKET_KEYFRAME) {
          this.lastKeyframePacket = wsMsg;
          this.lastKeyframeAt = Date.now();
        }

        this.broadcastFrame(wsMsg);
      });

      this.scrcpySession.videoSocket.on('data', (data: Buffer) => {
        this.streamParser!.push(data);
      });

      this.scrcpySession.videoSocket.on('error', (err) => {
        logger.error({ err, serial: this.serial }, 'scrcpy video socket error');
      });

      this.scrcpySession.videoSocket.on('close', () => {
        logger.warn({ serial: this.serial }, 'scrcpy video socket closed');
      });

      // Parse audio stream — same packet format, tag as PACKET_AUDIO
      if (this.scrcpySession.audioSocket) {
        this.audioParser = new ScrcpyStreamParser();

        this.audioParser.on('packet', (packet: ScrcpyPacket) => {
          // Rewrite type to PACKET_AUDIO so browser knows it's audio
          const audioPacket = { ...packet, type: PACKET_AUDIO };
          const wsMsg = ScrcpyStreamParser.buildWsMessage(audioPacket);
          this.broadcastFrame(wsMsg);
        });

        this.scrcpySession.audioSocket.on('data', (data: Buffer) => {
          this.audioParser!.push(data);
        });

        this.scrcpySession.audioSocket.on('error', (err) => {
          logger.error({ err, serial: this.serial }, 'scrcpy audio socket error');
        });
      }

      // Messages FROM the device come on the control socket — we care about
      // DEVICE_CLIPBOARD (the getClipboard reply).
      this.scrcpySession.controlSocket.on('data', (data: Buffer) =>
        this.handleDeviceMessages(data)
      );

      return true;
    })().finally(() => {
      this.startingStream = null;
    });

    return this.startingStream;
  }

  /**
   * Winds down the stream after the last viewer.
   *
   * The grace period is so a page refresh or tab switch doesn't cost another
   * scrcpy restart, which takes about two seconds.
   */
  private scheduleStreamStop(): void {
    if (this.streamStopTimer) clearTimeout(this.streamStopTimer);

    this.streamStopTimer = setTimeout(() => {
      this.streamStopTimer = null;
      if (this.clients.size > 0) return;
      void this.stopStream();
    }, STREAM_IDLE_MS);
  }

  private async stopStream(): Promise<void> {
    if (!this.scrcpySession) return;

    logger.info({ serial: this.serial }, 'No viewers — winding down stream');
    const session = this.scrcpySession;
    this.scrcpySession = null;
    this.streamParser = null;
    this.audioParser = null;
    // The cached packets describe a stream that no longer exists.
    this.lastConfigPacket = null;
    this.lastKeyframePacket = null;
    this.lastKeyframeAt = 0;

    try {
      await session.stop();
    } catch (err) {
      logger.error({ err, serial: this.serial }, 'Error while stopping scrcpy');
    }
  }

  /**
   * Send a control message through scrcpy's control socket.
   *
   * Control needs the scrcpy socket, which since lazy start may be wound down —
   * so a command from the panel sent without an open viewer must first wake the
   * stream.
   */
  async sendControl(msg: any): Promise<void> {
    if (!this.scrcpySession) await this.ensureStream();
    this.handleInput(msg);
  }

  /**
   * Read the clipboard via scrcpy — the right path on Android 10+, where
   * `service call clipboard` from the shell is restricted and on newer versions
   * throws (and the parser turned that into garbage). We send GET_CLIPBOARD and
   * wait for DEVICE_CLIPBOARD; if the device doesn't answer within ~0.5s
   * (Samsung/A16 won't return the clipboard from the background), we return the
   * last value captured from scrcpy autosync during the session.
   */
  async getClipboard(): Promise<string> {
    if (!this.scrcpySession) await this.ensureStream();
    const session = this.scrcpySession;
    if (!session) return this.lastClipboard ?? '';
    return new Promise<string>((resolve) => {
      let finished = false;
      const finish = (text: string) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        this.pendingClipboard = this.pendingClipboard.filter((r) => r !== onReply);
        resolve(text);
      };
      const onReply = (text: string) => finish(text);
      // GET with NONE=0 (no copy injection). Some devices (Samsung/A16) do NOT
      // answer a GET from the background — then after a short wait we return the
      // last value captured from autosync (a clipboard change during the session).
      const timer = setTimeout(() => finish(this.lastClipboard ?? ''), 500);
      this.pendingClipboard.push(onReply);
      try {
        session.controlSocket.write(encodeGetClipboard(0));
      } catch {
        finish(this.lastClipboard ?? '');
      }
    });
  }

  /** Parses device messages from the control socket (DEVICE_CLIPBOARD = type 0). */
  private handleDeviceMessages(data: Buffer): void {
    this.messageBuffer = Buffer.concat([this.messageBuffer, data]);
    for (;;) {
      if (this.messageBuffer.length < 1) break;
      const kind = this.messageBuffer[0];
      if (kind === 0) {
        // DEVICE_CLIPBOARD: [type(1)][length(4 BE)][utf-8]
        if (this.messageBuffer.length < 5) break;
        const len = this.messageBuffer.readUInt32BE(1);
        if (this.messageBuffer.length < 5 + len) break;
        const text = this.messageBuffer.subarray(5, 5 + len).toString('utf-8');
        this.messageBuffer = this.messageBuffer.subarray(5 + len);
        // Cache the last autosync value — on devices that don't answer a GET
        // from the background (Samsung/A16), it's the only clipboard source.
        this.lastClipboard = text;
        const waiting = this.pendingClipboard;
        this.pendingClipboard = [];
        for (const r of waiting) r(text);
      } else if (kind === 1) {
        // ACK_CLIPBOARD: [type(1)][sequence(8)]
        if (this.messageBuffer.length < 9) break;
        this.messageBuffer = this.messageBuffer.subarray(9);
      } else {
        // Unknown type — we don't know its length, so we clear the buffer to
        // avoid getting stuck on desync.
        this.messageBuffer = Buffer.alloc(0);
        break;
      }
    }
  }

  private handleInput(msg: any): void {
    // A touch, key, or scroll is the only trace left by someone working solely
    // in the viewer — the server doesn't see these messages, since they go
    // straight to the provider.
    this.hadInput = true;
    // Session action log (recording module). No-op when this device isn't being
    // recorded — just a map lookup, so the disabled module costs nothing.
    recordAction(this.serial, msg);
    if (!this.scrcpySession) return;

    const { screenWidth, screenHeight, controlSocket } = this.scrcpySession;

    if (msg.type === 'touch') {
      const actionMap: Record<string, number> = { down: 0, up: 1, move: 2 };
      const action = actionMap[msg.action] ?? 2;
      const pointerId = msg.pointerId !== undefined ? BigInt(msg.pointerId) : BigInt(-1);
      controlSocket.write(encodeTouchEvent(action, msg.x, msg.y, screenWidth, screenHeight, pointerId));
    } else if (msg.type === 'key') {
      const action = msg.action === 'up' ? 1 : 0;
      controlSocket.write(encodeKeyEvent(action, msg.keyCode, msg.metaState ?? 0));
    } else if (msg.type === 'text') {
      controlSocket.write(encodeInjectText(msg.text));
    } else if (msg.type === 'scroll') {
      controlSocket.write(encodeScrollEvent(msg.x, msg.y, screenWidth, screenHeight, msg.scrollX ?? 0, msg.scrollY ?? 0));
    } else if (msg.type === 'expandNotifications') {
      controlSocket.write(encodeExpandNotificationPanel());
    } else if (msg.type === 'expandSettings') {
      controlSocket.write(encodeExpandSettingsPanel());
    } else if (msg.type === 'collapsePanels') {
      controlSocket.write(encodeCollapsePanels());
    } else if (msg.type === 'setClipboard') {
      controlSocket.write(encodeSetClipboard(msg.text, msg.paste ?? true));
    } else if (msg.type === 'screenPower') {
      controlSocket.write(encodeSetScreenPowerMode(msg.mode));
    } else if (msg.type === 'rotate') {
      controlSocket.write(encodeRotateDevice());
    }
  }

  private broadcastFrame(data: Buffer): void {
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  /** Last announced status — needed to rewrite the snapshot on each heartbeat. */
  private currentStatus = 'offline';

  private buildState(status: string) {
    return {
      serial: this.serial,
      status,
      providerId: config.PROVIDER_ID,
      // EXTERNAL_HOST, not ADB_HOST: this address is opened by the user's
      // browser, not the provider. With `127.0.0.1` every viewer looked for the
      // stream on their own machine and found nothing.
      streamUrl: buildStreamUrl(
        externalAddress(),
        this.wsPort,
        config.EXTERNAL_STREAM_BASE,
        Boolean(config.TLS_CERT && config.TLS_KEY)
      ),
      properties: this.properties,
      timestamp: Date.now(),
    };
  }

  /**
   * State snapshot in Redis — the server rebuilds devices from it after a
   * restart.
   *
   * We rewrite it rather than just extend its life: `expire` on a key that
   * already vanished does nothing. A single gap longer than a minute was enough
   * for the snapshot to be lost for good — and then the device stayed offline
   * in the DB despite flowing heartbeats, because there was nothing to rebuild
   * it from.
   */
  /**
   * Waits for an image size change.
   *
   * A screen rotation only succeeds when the foreground app allows landscape —
   * the launcher usually doesn't. It can't be predicted from outside, but it
   * can be checked after the fact: a real rotation changes the capture session,
   * and scrcpy then sends a session packet with the new size. No such packet
   * means nothing rotated.
   */
  async waitForResize(timeoutMs = 1500): Promise<boolean> {
    if (!this.streamParser) return false;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.streamParser?.off('session', onSession);
        resolve(false);
      }, timeoutMs);

      const onSession = () => {
        clearTimeout(timer);
        this.streamParser?.off('session', onSession);
        resolve(true);
      };

      this.streamParser!.once('session', onSession);
    });
  }

  private async writeSnapshot(status: string): Promise<void> {
    await this.redis.hset(
      `mdf:device:${this.serial}`,
      'state',
      JSON.stringify(this.buildState(status))
    );
    await this.redis.expire(`mdf:device:${this.serial}`, 60);
  }

  private async publishState(status: string): Promise<void> {
    this.currentStatus = status;
    await this.redis.publish('mdf:device:state', JSON.stringify(this.buildState(status)));
    await this.writeSnapshot(status);
  }

  /**
   * Refreshes health no more than once per HEALTH_INTERVAL_MS.
   * A read error keeps the previous value — a phone briefly unreachable over
   * `adb shell` has no reason to drop off the list with an empty battery.
   */
  /**
   * A heartbeat for the on-phone agent.
   *
   * The agent has no way to tell whether the host is really talking — from
   * inside Android a hung transport looks identical to a working one. Touching
   * a file over THE SAME channel in question is the only honest proof that adb
   * works.
   *
   * Phones without the agent don't have this directory; silence then is correct
   * and there's no reason to log it on every attempt.
   */
  private async touchAgentHeartbeat(): Promise<void> {
    try {
      await executeShell(
        this.tracker,
        this.serial,
        'touch /sdcard/Android/data/dev.mdf.agent/files/heartbeat'
      );
    } catch {
      // No agent on the phone — nothing happens.
    }
  }

  private async refreshHealth(): Promise<void> {
    if (Date.now() - this.healthCollectedAt < HEALTH_INTERVAL_MS) return;

    try {
      const health = toSummary(await collectHealth(this.tracker, this.serial));
      // Reading SIM cards must not topple health: no modem or a different dump
      // format should mean "unknown", not "no battery".
      const sim = await collectSim(this.serial).catch(() => null);
      this.health = { ...health, sim };
      // Same cadence as health (~60s): the phone is already being polled then,
      // and the agent only waits for a signal after five minutes of silence.
      await this.touchAgentHeartbeat();
      this.healthCollectedAt = Date.now();
      this.healthPending = true;
    } catch (err) {
      logger.debug({ serial: this.serial, err }, 'Failed to read health');
    }
  }

  /**
   * Consumes a ticket and returns the serial it granted access to.
   *
   * `GETDEL` reads and deletes in one operation, so two concurrent connections
   * can't use the same ticket. The ticket expires after a minute — it should
   * last for one connection attempt, not sit in the browser history as a
   * permanent key to the viewer.
   */
  private async consumeTicket(ticket: string | null, prefix = 'mdf:stream-ticket:'): Promise<string | null> {
    if (!ticket) return null;
    try {
      return await this.redis.getdel(`${prefix}${ticket}`);
    } catch (err) {
      logger.error({ err }, 'Failed to check ticket');
      return null;
    }
  }

  private async publishHeartbeat(): Promise<void> {
    const health = this.healthPending ? this.health : undefined;
    this.healthPending = false;

    // Activity is gathered from two sources and reset on send: the heartbeat
    // says "something happened in the last five seconds", not "something
    // happened at some point".
    const activity = this.hadInput || consumeBridgeActivity(this.serial);
    this.hadInput = false;

    await this.redis.publish(
      'mdf:device:heartbeat',
      JSON.stringify({
        serial: this.serial,
        providerId: config.PROVIDER_ID,
        timestamp: Date.now(),
        // The provider version rides with every beat: the server compares it to
        // its own and reports a mismatch. With providers on several machines
        // this is the most common cause of "weird" behavior — someone updated
        // one and forgot the other.
        version: buildInfo.version,
        commit: buildInfo.commit,
        ...(activity ? { activity: true } : {}),
        ...(health ? { health } : {}),
      })
    );
    await this.writeSnapshot(this.currentStatus);
    this.lastSignal = Date.now();
  }

  /**
   * Closes all stream viewers.
   *
   * Control goes over a WebSocket straight to the provider, and the ticket only
   * guards ESTABLISHING the connection — once open, it stayed open. The result:
   * after a session was released, a separate viewer window nobody closed kept
   * controlling the phone, even though the device was free (or held by someone
   * else). The server calls this at every session end; an old window can't open
   * a new connection, because `/stream-ticket` only issues a ticket to the owner
   * of the active session.
   */
  disconnectViewers(reason: string): number {
    const howMany = this.clients.size;
    for (const ws of this.clients) {
      try {
        // 4001: session end. The viewer then shows "disconnected" and doesn't
        // try to reconnect.
        ws.close(4001, reason);
      } catch {
        // The socket may already be dead — we remove it anyway.
      }
    }
    this.clients.clear();
    if (howMany > 0) {
      logger.info({ serial: this.serial, howMany }, 'Disconnected stream viewers after session end');
      this.scheduleStreamStop();
    }
    return howMany;
  }

  async stop(): Promise<void> {
    logger.info({ serial: this.serial }, 'Stopping device worker');

    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    if (this.streamStopTimer) {
      clearTimeout(this.streamStopTimer);
      this.streamStopTimer = null;
    }

    // Stop remote debug if active
    await stopRemoteDebug(this.serial);

    // Stop scrcpy
    if (this.scrcpySession) {
      await this.scrcpySession.stop();
      this.scrcpySession = null;
    }

    for (const client of this.clients) {
      client.close();
    }
    this.clients.clear();
    // A DevTools link rides this port — drop it with the port, and its forward.
    closeDevtools(this.serial);

    if (this.wss) {
      this.wss.close();
      this.wss = null;
      // The http(s) server holds the port, not the WebSocketServer itself —
      // without this the port stayed occupied after the phone stopped.
      this.tlsServer?.close();
      this.tlsServer = null;
    }

    await this.publishState('offline');
    await this.redis.del(`mdf:device:${this.serial}`);

    logger.info({ serial: this.serial }, 'Device worker stopped');
  }
}
