import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pino from 'pino';

/**
 * The iPhone's own H.264 screen stream (CoreMediaIO, like Vysor) — the fast
 * preview. The native helper (native/ios-screen-capture) runs ONCE per phone and
 * stays up: starting or stopping a capture switches the phone's USB configuration,
 * which drops the go-ios tunnel and WDA (notes/en/ios-preview-cmio.md). Viewers come
 * and go; the capture doesn't.
 */

const log = pino({ level: process.env.NODE_ENV === 'production' ? 'info' : 'debug' });

export const HELPER_BIN = fileURLToPath(
  new URL('../native/ios-screen-capture/IosScreenCapture.app/Contents/MacOS/IosScreenCapture', import.meta.url)
);

export const FRAME_CONFIG = 1;
export const FRAME_KEY = 2;
export const FRAME_DELTA = 3;
const HEADER = 13;
/** A GOP longer than this is not kept for late joiners (they wait for the next keyframe). */
const MAX_GOP_FRAMES = 240;
const RESPAWN_MS = 3000;
const RESPAWN_MAX_MS = 300_000;

/**
 * Delay before restarting the helper. Every start switches the phone's USB
 * configuration and drops WDA, so a helper that keeps dying without a frame
 * (screen off, phone gone) backs off instead of flapping the USB every few seconds.
 */
export function respawnDelay(failuresWithoutFrame: number): number {
  return Math.min(RESPAWN_MAX_MS, RESPAWN_MS * 2 ** failuresWithoutFrame);
}

export interface VideoConfig {
  codec: string;
  width: number;
  height: number;
  /** avcC, base64 — WebCodecs `description`. */
  description: string;
}

export interface VideoFrame {
  type: typeof FRAME_KEY | typeof FRAME_DELTA;
  ptsUs: number;
  data: Buffer;
}

export interface VideoSink {
  onConfig(config: VideoConfig): void;
  onFrame(frame: VideoFrame): void;
}

/** Splits the helper's stdout into frames; keeps the remainder between chunks. */
export class FrameParser {
  private buf: Buffer = Buffer.alloc(0);
  constructor(private readonly emit: (type: number, ptsUs: number, payload: Buffer) => void) {}
  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let off = 0;
    while (this.buf.length - off >= HEADER) {
      const len = this.buf.readUInt32BE(off + 1);
      if (this.buf.length - off < HEADER + len) break;
      const type = this.buf.readUInt8(off);
      const pts = Number(this.buf.readBigUInt64BE(off + 5));
      this.emit(type, pts, this.buf.subarray(off + HEADER, off + HEADER + len));
      off += HEADER + len;
    }
    this.buf = off ? this.buf.subarray(off) : this.buf;
  }
}

interface Capture {
  proc: ChildProcess | null;
  config: VideoConfig | null;
  /** Frames since the last keyframe — a new viewer gets them and sees the picture at once. */
  gop: VideoFrame[];
  sinks: Set<VideoSink>;
  stopped: boolean;
  firstFrame: boolean;
  failures: number;
}

const captures = new Map<string, Capture>();

export function videoAvailable(): boolean {
  return process.platform === 'darwin' && fs.existsSync(HELPER_BIN);
}

/**
 * Starts the phone's capture (idempotent). `onStarted` fires on the first frame
 * of every (re)start — the USB switch has happened by then, so the caller
 * re-establishes the tunnel and WDA.
 */
export function startVideo(udid: string, uniqueId: string | null, onStarted: () => void): void {
  if (captures.has(udid) || !videoAvailable()) return;
  const cap: Capture = { proc: null, config: null, gop: [], sinks: new Set(), stopped: false, firstFrame: false, failures: 0 };
  captures.set(udid, cap);

  const run = () => {
    if (cap.stopped) return;
    cap.firstFrame = false;
    const proc = spawn(HELPER_BIN, uniqueId ? [uniqueId] : [], { stdio: ['ignore', 'pipe', 'pipe'] });
    cap.proc = proc;
    const parser = new FrameParser((type, ptsUs, payload) => {
      if (type === FRAME_CONFIG) {
        try {
          cap.config = JSON.parse(payload.toString('utf8')) as VideoConfig;
        } catch {
          return;
        }
        cap.gop = [];
        for (const s of cap.sinks) safe(() => s.onConfig(cap.config!));
        return;
      }
      if (type !== FRAME_KEY && type !== FRAME_DELTA) return;
      const frame: VideoFrame = { type, ptsUs, data: Buffer.from(payload) };
      if (type === FRAME_KEY) cap.gop = [frame];
      else if (cap.gop.length && cap.gop.length < MAX_GOP_FRAMES) cap.gop.push(frame);
      else cap.gop = [];
      if (!cap.firstFrame) {
        cap.firstFrame = true;
        cap.failures = 0;
        log.info({ udid, config: cap.config && { codec: cap.config.codec, w: cap.config.width, h: cap.config.height } }, 'ios-video: capturing');
        safe(onStarted);
      }
      for (const s of cap.sinks) safe(() => s.onFrame(frame));
    });
    proc.stdout?.on('data', (c: Buffer) => parser.push(c));
    let errTail = '';
    proc.stderr?.on('data', (c: Buffer) => { errTail = (errTail + c.toString()).slice(-1000); });
    proc.on('error', (err) => log.warn({ udid, err: err.message }, 'ios-video: helper failed to start'));
    proc.on('exit', (code, signal) => {
      cap.proc = null;
      cap.config = null;
      cap.gop = [];
      if (cap.stopped) return;
      if (!cap.firstFrame) cap.failures++;
      const delay = respawnDelay(cap.failures);
      log.warn({ udid, code, signal, delayMs: delay, stderr: errTail.trim().split('\n').slice(-3) }, 'ios-video: helper exited — restarting');
      setTimeout(run, delay).unref();
    });
  };
  run();
}

export function stopVideo(udid: string): void {
  const cap = captures.get(udid);
  if (!cap) return;
  cap.stopped = true;
  captures.delete(udid);
  cap.proc?.kill();
}

export function isVideoRunning(udid: string): boolean {
  const cap = captures.get(udid);
  return !!cap?.proc && cap.firstFrame;
}

/** Subscribes a viewer: config + current GOP at once, then live frames. Returns unsubscribe. */
export function subscribeVideo(udid: string, sink: VideoSink): (() => void) | null {
  const cap = captures.get(udid);
  if (!cap) return null;
  if (cap.config) {
    sink.onConfig(cap.config);
    for (const f of cap.gop) sink.onFrame(f);
  }
  cap.sinks.add(sink);
  return () => { cap.sinks.delete(sink); };
}

function safe(fn: () => void): void {
  try { fn(); } catch { /* one bad viewer must not stop the others */ }
}
