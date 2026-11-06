import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import { config } from './config.js';

/**
 * Audio from the attached iPhone (counterpart of Android's TalkBack audio): a
 * native helper (native/ios-audio-capture) pulls PCM via CoreMediaIO and pushes
 * it to stdout, and this module manages it — spawns one per phone, parses the
 * format header, slices the continuous PCM into equal frames (~20 ms), and fans
 * out to subscribers (the WS layer). One helper per phone, refcounted: starts on
 * the first listener, dies with the last.
 *
 * Helper contract (see native/ios-audio-capture/README.md):
 *   stdout: line 1 = JSON header {sampleRate,channels,bits,float}, rest = raw PCM
 *   `list` → JSON [{uniqueID,name,modelID,manufacturer}] of muxed devices
 */

const log = pino({ level: process.env.NODE_ENV === 'production' ? 'info' : 'debug' });
const exec = promisify(execFile);

/** Helper binary: native/ sits next to src/ and dist/, so the path works in both. */
const HELPER_BIN = fileURLToPath(
  new URL('../native/ios-audio-capture/IosAudioCapture.app/Contents/MacOS/IosAudioCapture', import.meta.url),
);

export interface AudioFormat {
  sampleRate: number;
  channels: number;
  bits: number;
  float: boolean;
}

export interface AudioSink {
  /** Called once when the format is known (immediately if the helper already provided it). */
  onFormat?(format: AudioFormat): void;
  /** Next PCM frame (raw, in the header's format) + PTS in microseconds. */
  onFrame(frame: Buffer, ptsUs: number): void;
}

interface MuxedDevice {
  uniqueID: string;
  name: string;
  modelID?: string;
  manufacturer?: string;
}

/** PCM frame length. 20 ms like Android — low latency, even stream. */
const FRAME_MS = 20;

interface Capture {
  proc: ChildProcess;
  sinks: Set<AudioSink>;
  format: AudioFormat | null;
  frameBytes: number; // = samples/frame × channels × bytes/sample (after header)
  samplesPerFrame: number;
  leftover: Buffer; // PCM not yet sliced into a full frame
  samplesEmitted: number; // for PTS
  gotHeader: boolean;
  headerBuf: Buffer; // accumulated bytes until we hit the header's \n
}

const captures = new Map<string, Capture>();

/** List of muxed devices (for mapping udid ↔ uniqueID). */
export async function listMuxedDevices(): Promise<MuxedDevice[]> {
  try {
    const { stdout } = await exec(HELPER_BIN, ['list'], { timeout: 8000, killSignal: 'SIGKILL' });
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? (parsed as MuxedDevice[]) : [];
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'ios-audio: list failed (helper built? phone unlocked?)');
    return [];
  }
}

/**
 * udid → CoreMediaIO uniqueID (explicit map from env `IOS_AUDIO_UNIQUE_IDS`), or
 * `null` = "let the helper pick the only muxed device".
 *
 * We do NOT call `list` here: a separate short-lived `list` process DEREGISTERS
 * the DAL device on exit (refcount→0), and the next `capture` process must wait
 * for the full async RE-registration (>4 s) — which made it start with an empty
 * stream. With a single phone, `capture` without a uniqueID grabs the only device
 * itself (one process = CMIO stays "warm"). With multiple phones you must provide
 * the `IOS_AUDIO_UNIQUE_IDS` map (read uniqueID via the `list` command offline),
 * otherwise the helper takes whichever comes first.
 */
function resolveUniqueId(udid: string): string | null {
  return config.AUDIO_UNIQUE_IDS[udid] ?? null;
}

function computeFrame(format: AudioFormat): { frameBytes: number; samplesPerFrame: number } {
  const bytesPerSample = Math.max(1, Math.floor(format.bits / 8));
  const samplesPerFrame = Math.round((format.sampleRate * FRAME_MS) / 1000);
  return { frameBytes: samplesPerFrame * format.channels * bytesPerSample, samplesPerFrame };
}

/** Accumulates PCM and emits full frames to subscribers (PTS from the sample counter). */
function feedPcm(udid: string, cap: Capture, chunk: Buffer): void {
  if (cap.frameBytes <= 0) return; // without the header we don't know how to slice
  cap.leftover = cap.leftover.length ? Buffer.concat([cap.leftover, chunk]) : chunk;
  while (cap.leftover.length >= cap.frameBytes) {
    const frame = cap.leftover.subarray(0, cap.frameBytes);
    cap.leftover = cap.leftover.subarray(cap.frameBytes);
    const ptsUs = cap.format ? Math.round((cap.samplesEmitted / cap.format.sampleRate) * 1_000_000) : 0;
    cap.samplesEmitted += cap.samplesPerFrame;
    for (const sink of cap.sinks) {
      try { sink.onFrame(frame, ptsUs); } catch { /* one bad subscriber must not break the rest */ }
    }
  }
}

/** First stdout line = format header; the rest (and further chunks) = PCM. */
function onStdout(udid: string, cap: Capture, chunk: Buffer): void {
  if (cap.gotHeader) { feedPcm(udid, cap, chunk); return; }
  cap.headerBuf = cap.headerBuf.length ? Buffer.concat([cap.headerBuf, chunk]) : chunk;
  const nl = cap.headerBuf.indexOf(0x0a);
  if (nl === -1) return; // header not complete yet
  const line = cap.headerBuf.subarray(0, nl).toString('utf8');
  const rest = cap.headerBuf.subarray(nl + 1);
  cap.headerBuf = Buffer.alloc(0);
  cap.gotHeader = true;
  try {
    const h = JSON.parse(line);
    cap.format = { sampleRate: Number(h.sampleRate), channels: Number(h.channels), bits: Number(h.bits), float: Boolean(h.float) };
    const f = computeFrame(cap.format);
    cap.frameBytes = f.frameBytes; cap.samplesPerFrame = f.samplesPerFrame;
    log.info({ udid, format: cap.format, frameBytes: cap.frameBytes }, 'ios-audio: stream format');
    for (const sink of cap.sinks) { try { sink.onFormat?.(cap.format); } catch { /* ignore */ } }
  } catch (e) {
    log.warn({ udid, line, err: (e as Error).message }, 'ios-audio: bad format header');
  }
  feedPcm(udid, cap, rest);
}

function ensureCapture(udid: string): Capture | null {
  const existing = captures.get(udid);
  if (existing) return existing;
  const uniqueID = resolveUniqueId(udid);
  if (!uniqueID && Object.keys(config.AUDIO_UNIQUE_IDS).length > 0) {
    log.warn({ udid }, 'ios-audio: udid not in IOS_AUDIO_UNIQUE_IDS map — helper will take the first muxed device');
  }
  // capture without uniqueID → helper grabs the only muxed device (single phone).
  const args = uniqueID ? ['capture', uniqueID] : ['capture'];
  const proc = spawn(HELPER_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const cap: Capture = {
    proc, sinks: new Set(), format: null, frameBytes: 0, samplesPerFrame: 0,
    leftover: Buffer.alloc(0), samplesEmitted: 0, gotHeader: false, headerBuf: Buffer.alloc(0),
  };
  captures.set(udid, cap);
  proc.stdout?.on('data', (c: Buffer) => onStdout(udid, cap, c));
  let errTail = '';
  proc.stderr?.on('data', (c: Buffer) => { errTail = (errTail + c.toString()).slice(-2000); });
  proc.once('error', (err) => log.error({ udid, err: err.message }, 'ios-audio: helper failed to start'));
  proc.once('exit', (code, signal) => {
    captures.delete(udid);
    if (code && !signal) log.warn({ udid, code, stderr: errTail }, 'ios-audio: helper exited with an error');
  });
  log.info({ udid, uniqueID }, 'ios-audio: capture start');
  return cap;
}

/**
 * Opens the phone's audio stream for a subscriber. Returns close() — removes the
 * subscriber and kills the helper when it was the last one. Idempotent per phone.
 */
export function openAudio(udid: string, sink: AudioSink): () => void {
  const cap = ensureCapture(udid);
  if (!cap) throw new Error('ios-audio: failed to start capture (no muxed device?)');
  cap.sinks.add(sink);
  if (cap.format) { try { sink.onFormat?.(cap.format); } catch { /* ignore */ } }
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    cap.sinks.delete(sink);
    if (cap.sinks.size === 0 && captures.get(udid) === cap) {
      captures.delete(udid);
      cap.proc.kill('SIGTERM');
      log.info({ udid }, 'ios-audio: capture stop (no listeners)');
    }
  };
}

/** Hard stop of the phone capture (e.g. on session release). */
export function stopAudio(udid: string): void {
  const cap = captures.get(udid);
  if (!cap) return;
  captures.delete(udid);
  cap.sinks.clear();
  cap.proc.kill('SIGTERM');
}
