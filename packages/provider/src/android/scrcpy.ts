import path from 'node:path';
import net from 'node:net';
import { execSync as nodeExecSync } from 'node:child_process';
import pino from 'pino';
import type { DeviceTracker } from '../tracker.js';

const logger = pino({ level: 'debug' });

const SCRCPY_SERVER_PATH = '/data/local/tmp/scrcpy-server.jar';
const SCRCPY_JAR_LOCAL = path.resolve(
  import.meta.dirname,
  '../../../../vendor/scrcpy-server.jar'
);
const SCRCPY_VERSION = '4.1';

export interface ScrcpyOptions {
  maxSize?: number;
  bitRate?: number;
  maxFps?: number;
  /** Audio capture; requires Android 11+. */
  audio?: boolean;
}

export interface ScrcpySession {
  videoSocket: net.Socket;
  audioSocket: net.Socket | null;
  controlSocket: net.Socket;
  screenWidth: number;
  screenHeight: number;
  stop: () => Promise<void>;
}

/**
 * Push scrcpy-server.jar to device and start streaming.
 * Uses tunnel_forward mode: we forward a local port to the device's
 * abstract socket, then connect to it.
 *
 * Protocol (scrcpy 4.1, tunnel_forward=true) — confirmed from a byte dump of a
 * Samsung SM-A346B on Android 16:
 *   offset  0      : control byte 0x00
 *   offset  1..64  : device name, 64 bytes, zero-padded
 *   offset 65..68  : codec id, ASCII "h264"
 *   offset 69..72  : session packet flags, 0x80000000
 *   offset 73..76  : image width, uint32 BE
 *   offset 77..80  : image height, uint32 BE
 *   offset 81..    : data packets
 *
 * Compared to 3.1 there are now four flag bytes before the size — which is why
 * swapping just the .jar gave width 2147483648 and an unreadable stream. The
 * size now arrives in the session packet, which scrcpy repeats on every
 * capture-session change (e.g. screen rotation).
 *
 * The audio socket (audio=true) was confirmed the same way:
 *   offset  0..3   : codec id, ASCII "opus"
 *   offset  4..    : packets in the same format as video (12-byte header)
 * It carries no control byte and no device name — those come only on the first
 * socket.
 *
 * 1. Connection order is fixed: video, then audio (if enabled), then control.
 *    The wrong order yields a stream that looks corrupt, because each socket
 *    receives another's data.
 */

/** Audio codecs we can forward to the browser. */
const KNOWN_AUDIO_CODECS = ['opus', 'aac ', 'flac', 'raw '];

/**
 * scrcpy signals a failed audio capture with a value outside the codec list
 * (e.g. all zeros) — this happens for instance on Android below 11, where audio
 * capture does not exist. In that case we simply skip audio instead of feeding
 * the parser garbage.
 */
export function isKnownAudioCodec(header: Buffer): boolean {
  return KNOWN_AUDIO_CODECS.includes(header.toString('latin1'));
}
/**
 * Start the stream, retrying the WHOLE startup.
 *
 * Retrying just the sockets (the earlier approach here) fixes one case: the
 * server on the phone is alive but not yet listening. It does nothing for the
 * other — the server never came up, or already vanished. Then three connect
 * attempts fail within a second and a half and the preview is stuck on "waiting
 * for a frame" forever. Seen live: phone healthy, adb healthy, yet no image
 * until someone re-entered.
 *
 * The second approach restarts the server from scratch, because only that fixes
 * a phone whose previous process didn't survive the handshake.
 */
export async function startScrcpy(
  tracker: DeviceTracker,
  serial: string,
  options: ScrcpyOptions = {}
): Promise<ScrcpySession> {
  const APPROACHES = 2;

  for (let approach = 1; approach <= APPROACHES; approach++) {
    try {
      return await runOnce(tracker, serial, options);
    } catch (err) {
      if (approach === APPROACHES) throw err;
      logger.warn(
        { serial, approach, err: (err as Error).message },
        'Stream start failed — restarting scrcpy server from scratch'
      );
      await sleep(500);
    }
  }

  // Unreachable: the loop either returns a session or throws.
  throw new Error('Failed to start the stream');
}

async function runOnce(
  tracker: DeviceTracker,
  serial: string,
  options: ScrcpyOptions = {}
): Promise<ScrcpySession> {
  const { execSync } = await import('node:child_process');
  const fs = await import('node:fs');

  const maxSize = options.maxSize ?? 800;
  const withAudio = options.audio ?? true;
  const bitRate = options.bitRate ?? 2_000_000;
  const maxFps = options.maxFps ?? 30;

  logger.info({ serial, maxSize, bitRate, maxFps }, 'Starting scrcpy');

  // 1. Push scrcpy-server.jar via adb CLI (adbkit push unreliable in ESM)
  if (!fs.existsSync(SCRCPY_JAR_LOCAL)) {
    throw new Error(`scrcpy-server.jar not found at ${SCRCPY_JAR_LOCAL}`);
  }
  execSync(`adb -s ${serial} push "${SCRCPY_JAR_LOCAL}" ${SCRCPY_SERVER_PATH}`, { stdio: 'pipe' });
  logger.debug({ serial }, 'scrcpy-server.jar pushed');

  // 2. Forward local port via adb CLI
  const scid = Math.floor(Math.random() * 0x7FFFFFFF).toString(16);
  const localPort = await findFreePort();
  execSync(`adb -s ${serial} forward tcp:${localPort} localabstract:scrcpy_${scid}`, { stdio: 'pipe' });
  logger.debug({ serial, localPort, scid }, 'Port forwarded');


  // 3. Start scrcpy-server on device via adb shell
  const serverArgs = [
    `CLASSPATH=${SCRCPY_SERVER_PATH}`,
    'app_process',
    '/',
    'com.genymobile.scrcpy.Server',
    SCRCPY_VERSION,
    `scid=${scid}`,
    `log_level=info`,
    `max_size=${maxSize}`,
    `video_bit_rate=${bitRate}`,
    `max_fps=${maxFps}`,
    'tunnel_forward=true',
    'video_codec=h264',
    // Opus, because that's the decoder the browser uses via WebCodecs.
    `audio=${withAudio}`,
    'audio_codec=opus',
    'control=true',
    'stay_awake=true',
    'power_off_on_close=false',
  ];

  const { spawn } = await import('node:child_process');
  const shellProc = spawn('adb', ['-s', serial, 'shell', serverArgs.join(' ')], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  /**
   * The scrcpy server prints its first line only once it is listening. That is
   * the readiness signal; a fixed wait was guesswork and on one phone proved a
   * second too short — the connection hit `adb forward`, which accepted it and
   * closed it immediately.
   */
  let serverReady!: () => void;
  const readiness = new Promise<void>((resolve) => {
    serverReady = resolve;
  });

  shellProc.stdout.on('data', (data: Buffer) => {
    const msg = data.toString().trim();
    if (msg) logger.debug({ serial, scrcpy: msg }, 'scrcpy output');
    serverReady();
  });
  shellProc.stderr.on('data', (data: Buffer) => {
    const msg = data.toString().trim();
    if (msg) logger.debug({ serial, scrcpy: msg }, 'scrcpy stderr');
    serverReady();
  });

  /**
   * Cleans up after this scrcpy session: the process on the phone and the port
   * forward. Called both on a normal stop and on a failed start — without the
   * latter, every failed attempt left a dangling forward and a server on the
   * phone, which got in the way of later attempts. After a dozen or so preview
   * opens, several dozen of them piled up.
   */
  const cleanupScrcpy = () => {
    try {
      shellProc?.kill();
    } catch {
      // The process may already be gone.
    }
    try {
      execSync(`adb -s ${serial} shell pkill -f scrcpy`, { stdio: 'pipe' });
    } catch {
      // No process on the phone is the desired state, not an error.
    }
    try {
      execSync(`adb -s ${serial} forward --remove tcp:${localPort}`, { stdio: 'pipe' });
    } catch {
      // The forward may not have existed.
    }
  };

  // 4. Wait for the readiness signal, with an upper bound — a phone that stays
  // silent still gets its chance through the handshake retries below.
  await Promise.race([readiness, sleep(3000)]);
  // A brief pause after the first line: the server prints it just before
  // opening the socket, not after.
  await sleep(150);

  /**
   * Connect the sockets and perform the handshake.
   *
   * `adb forward` accepts the connection before the server on the phone has
   * started listening, then closes it right away. It shows up as a successful
   * connect whose first byte never arrives — a dead stream, even though the log
   * shows scrcpy started.
   *
   * A fixed wait doesn't solve it, because the threshold depends on the phone:
   * 1.5 s was enough on one, not on another. So instead of waiting longer we
   * redo the whole handshake — after a failed attempt the sockets are useless
   * and must be reopened.
   */
  const HANDSHAKE_ATTEMPTS = 3;

  let videoSocket!: net.Socket;
  let audioSocket: net.Socket | null = null;
  let controlSocket!: net.Socket;
  let dummy!: Buffer;

  for (let attemptNo = 1; attemptNo <= HANDSHAKE_ATTEMPTS; attemptNo++) {
    try {
      logger.debug({ serial, localPort, attemptNo }, 'Connecting video socket');
      videoSocket = await connectWithRetry(localPort, 5);

      // scrcpy dictates the order: audio before control.
      audioSocket = null;
      if (withAudio) {
        logger.debug({ serial }, 'Connecting audio socket');
        audioSocket = await connectWithRetry(localPort, 5);
      }

      logger.debug({ serial }, 'Connecting control socket');
      controlSocket = await connectWithRetry(localPort, 5);

      // scrcpy sends: dummy byte (1) + device name (64) + codec header
      dummy = await readExact(videoSocket, 1);
      break;
    } catch (err) {
      videoSocket?.destroy();
      audioSocket?.destroy();
      controlSocket?.destroy();

      if (attemptNo === HANDSHAKE_ATTEMPTS) {
        cleanupScrcpy();
        throw err;
      }
      logger.warn(
        { serial, attemptNo, err: (err as Error).message },
        'scrcpy handshake did not complete — retrying'
      );
      await sleep(700);
    }
  }

  logger.debug({ serial, dummy: dummy[0] }, 'Dummy byte received');

  const deviceNameBuf = await readExact(videoSocket, 64);
  const deviceName = deviceNameBuf.toString('utf-8').replace(/\0/g, '').trim();
  logger.info({ serial, deviceName }, 'scrcpy device name received');

  // Codec id (4 B), followed by the session packet (12 B) with the image size.
  const videoCodec = await readExact(videoSocket, 4);
  const sessionPacket = await readExact(videoSocket, 12);
  const screenWidth = sessionPacket.readUInt32BE(4);
  const screenHeight = sessionPacket.readUInt32BE(8);
  logger.debug(
    { serial, codec: videoCodec.toString('latin1'), screenWidth, screenHeight },
    'Video socket header'
  );

  // We strip the audio codec id here, because the parser already expects raw
  // packets. Left in the stream it would shift everything by 4 bytes.
  if (audioSocket) {
    const audioCodec = await readExact(audioSocket, 4);
    if (isKnownAudioCodec(audioCodec)) {
      logger.info({ serial, codec: audioCodec.toString('latin1') }, 'Audio enabled');
    } else {
      logger.warn(
        { serial, header: audioCodec.toString('hex') },
        'Device returns no audio — audio stream skipped'
      );
      audioSocket.destroy();
      audioSocket = null;
    }
  }

  logger.info(
    { serial, deviceName, screenWidth, screenHeight },
    'scrcpy streaming started'
  );

  const stop = async () => {
    logger.info({ serial }, 'Stopping scrcpy');
    videoSocket.destroy();
    (audioSocket as net.Socket | null)?.destroy();
    controlSocket.destroy();
    cleanupScrcpy();
  };

  return {
    videoSocket,
    audioSocket,
    controlSocket,
    screenWidth,
    screenHeight,
    stop,
  };
}

/**
 * Encode touch event as scrcpy control message.
 * Type 2 = INJECT_TOUCH_EVENT (14 bytes for scrcpy v2)
 */
export function encodeTouchEvent(
  action: number, // 0=DOWN, 1=UP, 2=MOVE
  x: number,
  y: number,
  screenWidth: number,
  screenHeight: number,
  pointerId: bigint = BigInt(-1)
): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt8(2, 0); // type: INJECT_TOUCH_EVENT
  buf.writeUInt8(action, 1); // action
  buf.writeBigInt64BE(pointerId, 2); // pointer id (-1 = mouse, 0+ = touch fingers)
  buf.writeInt32BE(Math.round(x * screenWidth), 10); // x
  buf.writeInt32BE(Math.round(y * screenHeight), 14); // y
  buf.writeUInt16BE(screenWidth, 18); // width
  buf.writeUInt16BE(screenHeight, 20); // height
  buf.writeUInt16BE(action === 1 ? 0 : 0xFFFF, 22); // pressure
  buf.writeInt32BE(pointerId === BigInt(-1) ? 1 : 0, 24); // action button (1=mouse btn, 0=touch)
  buf.writeInt32BE(action === 1 ? 0 : (pointerId === BigInt(-1) ? 1 : 0), 28); // buttons
  return buf;
}

/**
 * Encode key event as scrcpy control message.
 * Type 0 = INJECT_KEYCODE
 */
export function encodeKeyEvent(
  action: number, // 0=DOWN, 1=UP
  keyCode: number,
  metaState: number = 0
): Buffer {
  const buf = Buffer.alloc(14);
  buf.writeUInt8(0, 0); // type: INJECT_KEYCODE
  buf.writeUInt8(action, 1);
  buf.writeInt32BE(0, 2); // repeat
  buf.writeInt32BE(keyCode, 6); // keycode
  buf.writeInt32BE(metaState, 10); // metaState
  return buf;
}

/**
 * Encode text injection as scrcpy control message.
 * Type 1 = INJECT_TEXT — sends full UTF-8 string, supports Unicode/emoji.
 */
export function encodeInjectText(text: string): Buffer {
  const textBuf = Buffer.from(text, 'utf8');
  const buf = Buffer.alloc(1 + 4 + textBuf.length);
  buf.writeUInt8(1, 0); // type: INJECT_TEXT
  buf.writeUInt32BE(textBuf.length, 1); // text length
  textBuf.copy(buf, 5);
  return buf;
}

/**
 * Encode scroll event as scrcpy control message.
 * Type 3 = INJECT_SCROLL_EVENT
 */
export function encodeScrollEvent(
  x: number,
  y: number,
  screenWidth: number,
  screenHeight: number,
  scrollX: number, // horizontal scroll (negative = left)
  scrollY: number  // vertical scroll (negative = down)
): Buffer {
  const buf = Buffer.alloc(21);
  buf.writeUInt8(3, 0); // type: INJECT_SCROLL_EVENT
  buf.writeInt32BE(Math.round(x * screenWidth), 1);
  buf.writeInt32BE(Math.round(y * screenHeight), 5);
  buf.writeUInt16BE(screenWidth, 9);
  buf.writeUInt16BE(screenHeight, 11);
  buf.writeInt16BE(Math.round(scrollX), 13); // hscroll (float encoded as fixed-point)
  buf.writeInt16BE(Math.round(scrollY), 15); // vscroll
  buf.writeInt32BE(0, 17); // buttons
  return buf;
}

/**
 * Type 4 = BACK_OR_SCREEN_ON
 */
export function encodeBackOrScreenOn(action: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt8(4, 0);
  buf.writeUInt8(action, 1); // 0=DOWN, 1=UP
  return buf;
}

/**
 * Type 5 = EXPAND_NOTIFICATION_PANEL
 */
export function encodeExpandNotificationPanel(): Buffer {
  return Buffer.from([5]);
}

/**
 * Type 6 = EXPAND_SETTINGS_PANEL
 */
export function encodeExpandSettingsPanel(): Buffer {
  return Buffer.from([6]);
}

/**
 * Type 7 = COLLAPSE_PANELS
 */
export function encodeCollapsePanels(): Buffer {
  return Buffer.from([7]);
}

/**
 * Type 8 = GET_CLIPBOARD (copy_key: NONE=0, COPY=1, CUT=2)
 */
export function encodeGetClipboard(copyKey: number = 0): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt8(8, 0);
  buf.writeUInt8(copyKey, 1);
  return buf;
}

/**
 * Type 9 = SET_CLIPBOARD
 */
export function encodeSetClipboard(text: string, paste: boolean = true): Buffer {
  const textBuf = Buffer.from(text, 'utf8');
  const buf = Buffer.alloc(1 + 8 + 1 + 4 + textBuf.length);
  buf.writeUInt8(9, 0); // type
  buf.writeBigInt64BE(BigInt(0), 1); // sequence (0 = no ack needed)
  buf.writeUInt8(paste ? 1 : 0, 9); // paste flag
  buf.writeUInt32BE(textBuf.length, 10); // text length
  textBuf.copy(buf, 14);
  return buf;
}

/**
 * Type 10 = SET_SCREEN_POWER_MODE
 * mode: 0=OFF, 2=NORMAL
 */
export function encodeSetScreenPowerMode(mode: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt8(10, 0);
  buf.writeUInt8(mode, 1);
  return buf;
}

/**
 * Type 17 = RESET_VIDEO
 *
 * Asks the server for an immediate key frame together with the config.
 * Without it a new viewer gets the last remembered frame and sees the screen
 * from before they joined — until something moves on the phone, the encoder has
 * no reason to send anything new.
 */
export function encodeResetVideo(): Buffer {
  return Buffer.from([17]);
}

/**
 * Type 11 = ROTATE_DEVICE
 */
export function encodeRotateDevice(): Buffer {
  return Buffer.from([11]);
}

// --- Helpers ---

function connectWithRetry(port: number, maxRetries: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let attempt = 0;

    function tryConnect() {
      attempt++;
      const socket = net.createConnection({ port, host: '127.0.0.1' }, () => {
        resolve(socket);
      });
      socket.on('error', (err) => {
        if (attempt < maxRetries) {
          setTimeout(tryConnect, 500);
        } else {
          reject(new Error(`Failed to connect after ${maxRetries} attempts: ${err.message}`));
        }
      });
    }

    tryConnect();
  });
}

/**
 * Reads exactly `count` bytes from the socket in PAUSED mode.
 *
 * The previous version attached a 'data' listener for the duration of a single
 * read and detached it right after. The socket stayed in flowing mode, so
 * anything that arrived between reads was emitted with no listener and lost. On
 * a real device scrcpy sends the control byte and the 64-byte name in one TCP
 * segment — reading one byte dropped the other 64, so the device name and image
 * dimensions were read at an offset and came out as garbage (width 1703444480).
 * `socket.unshift()` doesn't save it: it isn't reliable in flowing mode.
 *
 * In paused mode `socket.read(n)` returns either exactly n bytes or null,
 * leaving the data in the buffer — nothing is lost. The socket stays paused
 * after the handshake; only the stream consumer resumes it, by attaching its
 * own 'data' listener, and it gets the data from the right place.
 */
function readExact(socket: net.Socket, count: number, timeoutMs = 10000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    socket.pause();

    let timer: ReturnType<typeof setTimeout>;

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('readable', attempt);
      socket.removeListener('error', onError);
      socket.removeListener('end', onEnd);
    };

    function attempt() {
      const chunk = socket.read(count) as Buffer | null;
      if (!chunk) return;

      cleanup();
      // After the stream closes, read(n) returns the rest of the buffer, even
      // when it is shorter than n. Without this check the function would
      // quietly return a truncated header, and the caller would read its values
      // at an offset — exactly the bug this was meant to fix.
      if (chunk.length !== count) {
        reject(
          new Error(
            `Socket closed while waiting for ${count} bytes (received ${chunk.length})`
          )
        );
        return;
      }
      resolve(chunk);
    }

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const onEnd = () => {
      cleanup();
      reject(new Error(`Socket closed while waiting for ${count} bytes`));
    };

    timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${count} bytes`));
    }, timeoutMs);

    socket.on('readable', attempt);
    socket.on('error', onError);
    socket.on('end', onEnd);
    attempt();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

/** Exported for tests — reading frames without a device. */
export const __testing = { readExact };

/**
 * Removes port forwards left over from this device's earlier scrcpy sessions.
 *
 * A normal stream stop cleans up after itself, but an abrupt provider exit or a
 * failed start left an entry pointing nowhere. With lazy stream startup there
 * are dozens of preview opens a day, so these leftovers build up fast — after a
 * dozen or so I've seen forty of them.
 *
 * We match only our own forwards (`localabstract:scrcpy_`) and only for the
 * given device.
 */
export function removeStaleForwards(serial: string): number {
  try {
    const forwardList = nodeExecSync('adb forward --list', { encoding: 'utf-8' }) as string;
    const ours = forwardList
      .split('\n')
      .map((line: string) => line.trim().split(/\s+/))
      .filter(
        (parts: string[]) =>
          parts[0] === serial && parts[2]?.startsWith('localabstract:scrcpy_')
      );

    for (const [, local] of ours) {
      try {
        nodeExecSync(`adb -s ${serial} forward --remove ${local}`, { stdio: 'pipe' });
      } catch {
        // It may have vanished in the meantime.
      }
    }
    return ours.length;
  } catch {
    return 0;
  }
}
