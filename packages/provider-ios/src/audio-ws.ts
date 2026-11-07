import http from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import fs from 'node:fs';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { config, AUDIO_TLS } from './config.js';
import { openAudio, type AudioFormat } from './audio.js';
import { subscribeVideo, FRAME_KEY } from './video.js';

/**
 * WS audio server for iOS phones. One per provider process (udid in the
 * `/devices/:udid/audio` path), since one process serves all phones. The
 * on-the-wire frame format is IDENTICAL to Android (packages/provider/.../scrcpy-stream-parser):
 *   [type u8][pts u64be µs][payload] — type=PACKET_AUDIO(3).
 * So the web demultiplexes with the same code; only the payload differs:
 * Android = Opus, iOS = raw PCM (format described in the first JSON message,
 * because the browser needs sampleRate/channels to do int16→Float32 without WebCodecs).
 *
 * Authorization: the same one-time ticket as the Android stream
 * (`mdf:stream-ticket:<t>` → serial, atomic GETDEL). iOS MJPEG doesn't use a ticket,
 * so there's no collision — the ticket from `POST /devices/:serial/stream-ticket` is enough.
 */

const log = pino({ level: process.env.NODE_ENV === 'production' ? 'info' : 'debug' });

// Counterparts of the Android protocol constants (the web knows the same values).
const PACKET_AUDIO = 3;
const WS_HEADER_SIZE = 9;
/** Upper bound on WS buffer backlog — audio is "live", so we drop rather than bloat. */
const MAX_BUFFERED = 1_000_000;

const TICKET_PREFIX = 'mdf:stream-ticket:';

function wsMessage(frame: Buffer, ptsUs: number): Buffer {
  const msg = Buffer.allocUnsafe(WS_HEADER_SIZE + frame.length);
  msg.writeUInt8(PACKET_AUDIO, 0);
  msg.writeBigUInt64BE(BigInt(Math.max(0, Math.round(ptsUs))), 1);
  frame.copy(msg, WS_HEADER_SIZE);
  return msg;
}

/** Video backlog above which deltas are dropped until the next keyframe (a slow viewer catches up instead of lagging). */
const MAX_VIDEO_BUFFERED = 4_000_000;

/**
 * The fast preview: `/devices/:udid/video`. A JSON `videoConfig` message
 * (codec, size, avcC) on connect and on every format change (rotation), then binary
 * `[type u8][pts u64be µs][AVCC sample]`, type 2 = keyframe, 3 = delta.
 */
function serveVideo(ws: WebSocket, udid: string): void {
  let waitKey = true;
  const unsubscribe = subscribeVideo(udid, {
    onConfig: (config) => {
      waitKey = true;
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'videoConfig', ...config }));
    },
    onFrame: (frame) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_VIDEO_BUFFERED) { waitKey = true; return; }
      if (waitKey && frame.type !== FRAME_KEY) return;
      waitKey = false;
      const msg = Buffer.allocUnsafe(WS_HEADER_SIZE + frame.data.length);
      msg.writeUInt8(frame.type, 0);
      msg.writeBigUInt64BE(BigInt(Math.max(0, Math.round(frame.ptsUs))), 1);
      frame.data.copy(msg, WS_HEADER_SIZE);
      ws.send(msg);
    },
  });
  if (!unsubscribe) { ws.close(1011, 'video unavailable'); return; }
  ws.on('close', unsubscribe);
  ws.on('error', unsubscribe);
  log.info({ udid }, 'ios-video-ws: viewer connected');
}

async function onConnection(ws: WebSocket, req: http.IncomingMessage, redis: Redis): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const m = url.pathname.match(/^\/devices\/([^/?]+)\/(audio|video)$/);
  const ticket = url.searchParams.get('ticket');
  if (!m || !ticket) { ws.close(1008, 'bad request'); return; }
  const udid = m[1];

  // One-time ticket → serial; must match the udid from the path.
  let serial: string | null;
  try {
    serial = await redis.getdel(TICKET_PREFIX + ticket);
  } catch (e) {
    log.warn({ udid, err: (e as Error).message }, 'ios-audio-ws: Redis GETDEL of ticket failed');
    ws.close(1011, 'ticket check failed');
    return;
  }
  if (serial !== udid) { ws.close(1008, 'invalid ticket'); return; }
  if (m[2] === 'video') { serveVideo(ws, udid); return; }

  let close: (() => void) | null = null;
  const teardown = () => { const c = close; close = null; c?.(); };
  ws.on('close', teardown);
  ws.on('error', teardown);

  try {
    close = openAudio(udid, {
      onFormat: (format: AudioFormat) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'audioFormat', ...format }));
      },
      onFrame: (frame: Buffer, ptsUs: number) => {
        if (ws.readyState !== ws.OPEN) return;
        if (ws.bufferedAmount > MAX_BUFFERED) return; // backlog → drop, don't bloat
        ws.send(wsMessage(frame, ptsUs));
      },
    });
    // The connection may have closed during await openAudio.
    if (ws.readyState !== ws.OPEN) { teardown(); return; }
    log.info({ udid }, 'ios-audio-ws: listener connected');
  } catch (e) {
    log.warn({ udid, err: (e as Error).message }, 'ios-audio-ws: failed to open stream');
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'audioError', message: 'audio unavailable' }));
    ws.close(1011, 'audio unavailable');
  }
}

/** Starts the WS audio server (idempotent per process). Returns a handle to close it. */
export function startAudioWsServer(redis: Redis): { close(): void } {
  const wss = new WebSocketServer(
    AUDIO_TLS
      ? { server: startTlsServer() }
      : { port: config.AUDIO_WS_PORT },
  );
  wss.on('connection', (ws, req) => void onConnection(ws, req, redis));
  wss.on('error', (err) => log.error({ err: err.message }, 'ios-audio-ws: server error'));
  log.info({ port: config.AUDIO_WS_PORT, tls: AUDIO_TLS }, 'ios-audio-ws: WS audio server started');
  return { close: () => wss.close() };
}

/** HTTPS server behind wss (when TLS_CERT/TLS_KEY are set). */
function startTlsServer(): http.Server {
  const server = createHttpsServer({
    cert: fs.readFileSync(config.TLS_CERT),
    key: fs.readFileSync(config.TLS_KEY),
  });
  server.listen(config.AUDIO_WS_PORT);
  return server as unknown as http.Server;
}
