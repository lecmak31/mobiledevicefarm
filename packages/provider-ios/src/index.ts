import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import { execFile, execFileSync, spawn, execSync, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { Redis } from 'ioredis';
import pino from 'pino';
import { config, API_BASE_URL, audioStreamUrlFor, videoStreamUrlFor } from './config.js';
import { startVideo, stopVideo, isVideoRunning, videoAvailable } from './video.js';
import { staleTunnelPorts } from './tunnel-health.js';
import { allowedPeer } from './api-access.js';
import { wdaSettings } from './wda-settings.js';
import { keyActions } from './wda-keys.js';
import { axNav, stopAxNav, AX_ACTIONS, focusedElement, activationPredicate, type AxAction } from './ax-nav.js';
import { startAudioWsServer } from './audio-ws.js';
import { stopAudio } from './audio.js';
import { buildNodes, auditScreen } from './a11y-audit.js';
import { decodePng } from '@mdf/shared/a11y-audit';
import { listReports, collectCrashes, readArtifact as czytajArtefaktCrash } from './crash.js';
import { ThinInputClient } from './thin-input-client.js';
import { buildInfo } from './build-info.js';
import { cachedIosInfo, iosHealthSummary, type IosHealthSummary } from './health.js';
import { readIosDeviceInfo, readIosHardware } from './device-info.js';
import { IosAccessibility } from './accessibility.js';
import { isRotationRefused, isUrlNotHandled, postWdaCommand } from './wda-command.js';
import { isProtectedIosApp } from './protected-apps.js';
import { waitForWda } from './wda-readiness.js';
import {
  setTreeSource, startRecording, stopRecording, recordAction, isRecording, noteInput,
  readActionLog, prune, type WdaNode,
} from './recording.js';

const exec = promisify(execFile);
const log = pino({ level: process.env.NODE_ENV === 'production' ? 'info' : 'debug' });

/** Message shape expected by the server (device-subscriber.ts). */
interface DeviceState {
  serial: string;
  status: string;
  providerId: string;
  platform: 'ios';
  apiBaseUrl: string;
  streamUrl: string;
  /** Audio stream URL (WS, phone audio). Absent = audio disabled. */
  audioStreamUrl?: string;
  /** Fast H.264 preview (WS). Present only while the capture runs — else the web uses MJPEG. */
  videoStreamUrl?: string;
  properties: {
    model: string | null;
    manufacturer: string;
    marketName: string | null;
    sdkVersion: null;
    osVersion: string | null;
    abi: string;
    displayWidth: number | null;
    displayHeight: number | null;
    formFactor: 'phone' | 'tablet';
  };
  timestamp: number;
  health?: IosHealthSummary;
}

// --- Discovery via go-ios ---
async function listDevices(): Promise<string[]> {
  const { stdout } = await exec('ios', ['list'], { timeout: 8000, killSignal: 'SIGKILL' });
  return (JSON.parse(stdout).deviceList as string[]) ?? [];
}
async function deviceInfo(udid: string): Promise<Record<string, string>> {
  const info = await readIosHardware(udid, GOIOS_ENV);
  return Object.fromEntries(Object.entries(info).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** go-ios error "phone unpaired / unreachable" — we don't handle those. */
function isPairingError(msg: string): boolean {
  return /is the device paired|ReadPair|PairRecord|not found/i.test(msg);
}

const MODEL_NAMES: Record<string, string> = {
  'iPhone15,4': 'iPhone 15', 'iPhone15,5': 'iPhone 15 Plus',
  'iPhone16,1': 'iPhone 15 Pro', 'iPhone16,2': 'iPhone 15 Pro Max',
  'iPhone17,3': 'iPhone 16', 'iPhone18,3': 'iPhone 17',
  'iPad13,18': 'iPad (10. gen)', 'iPad13,19': 'iPad (10. gen)',
};

// --- Per-phone ports: env or a PERSISTENT per-udid assignment ---
//
// Previously indexed by the sorted list — fragile: unplugging one phone shifted
// the others' indices, and with them the ports/forwards. Now each udid gets its
// offset once and for good (state file), so a new phone gets a free slot and
// unplugging another moves nothing (zero-touch).
let allUdids: string[] = [];
/**
 * We skip unpaired / unreachable phones (go-ios: "is the device paired?", "not
 * found") — they don't clutter the log and we don't try WDA on them. Every
 * SKIP_WINDOW_MS we re-check them: the user may pair or plug them in meanwhile,
 * and then they return to service automatically.
 */
const skipped = new Map<string, number>(); // udid → until when to skip (ms epoch)
const SKIP_WINDOW_MS = 3 * 60_000;
const PORTS_STATE_FILE = `${process.env.HOME}/.mdf-ios-ports.json`;
let portAssignments: Record<string, number> = {};
try { portAssignments = JSON.parse(fs.readFileSync(PORTS_STATE_FILE, 'utf8')); } catch { /* first run */ }

function offsetFor(udid: string): number {
  if (portAssignments[udid] !== undefined) return portAssignments[udid];
  const used = new Set(Object.values(portAssignments));
  let o = 0;
  while (used.has(o)) o++;
  portAssignments[udid] = o;
  try { fs.writeFileSync(PORTS_STATE_FILE, JSON.stringify(portAssignments)); } catch { /* best-effort */ }
  return o;
}

// WDA /source on a busy screen is slow: an iPhone 17 home screen (~675 KB tree) took ~11 s,
// so the old 8 s limit failed every Inspector refresh there.
const WDA_SOURCE_TIMEOUT_MS = 30_000;

/** 504 when WDA was too slow, 502 when it failed — with the reason, not a bare status. */
function sourceError(res: http.ServerResponse, e: unknown) {
  const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
  res.writeHead(timeout ? 504 : 502, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({
    error: timeout ? `WDA did not return the UI tree within ${WDA_SOURCE_TIMEOUT_MS / 1000} s` : (e as Error)?.message ?? 'WDA error',
    code: timeout ? 'source_timeout' : 'source_failed',
  }));
}

function portsFor(udid: string) {
  const o = offsetFor(udid);
  return {
    wda: config.WDA_PORTY[udid] ?? config.WDA_PORT_BASE + o,
    fastInput: config.FASTINPUT_PORTS[udid] ?? config.FASTINPUT_PORT_BASE + o,
    mjpeg: config.MJPEG_PORTS[udid] ?? config.MJPEG_PORT_BASE + o,
  };
}

// --- Per-phone input client (lazy, reconnecting when it goes stale) ---
const clients = new Map<string, ThinInputClient>();
async function clientFor(udid: string): Promise<ThinInputClient> {
  const existing = clients.get(udid);
  if (existing && existing.connected) return existing;
  const k = new ThinInputClient({ port: portsFor(udid).fastInput });
  await k.connect();
  clients.set(udid, k);
  return k;
}

const sizes = new Map<string, { width: number; height: number }>();
const sizeMissUntil = new Map<string, number>();
/**
 * Screen size in points, from WDA (cached until WDA restarts). It used to ask the
 * FastInput agent, which this WDA doesn't carry: the local port accepted, then
 * every recorded gesture waited the agent's 2 s timeout. A miss is remembered
 * for 30 s instead of paid on every gesture.
 */
async function sizeFor(udid: string) {
  if (sizes.has(udid)) return sizes.get(udid)!;
  if ((sizeMissUntil.get(udid) ?? 0) > Date.now()) return null;
  try {
    const sid = await wdaSession(udid);
    if (sid) {
      const j: any = await fetch(`http://127.0.0.1:${portsFor(udid).wda}/session/${sid}/window/size`, {
        signal: AbortSignal.timeout(3000),
      }).then((r) => r.json());
      const v = j?.value;
      if (v && v.width > 0 && v.height > 0) {
        const r = { width: Math.round(v.width), height: Math.round(v.height) };
        sizes.set(udid, r);
        return r;
      }
    }
  } catch {
    // remembered below
  }
  sizeMissUntil.set(udid, Date.now() + 30_000);
  return null;
}

function buildState(udid: string, info: Record<string, string>, size: { width: number; height: number } | null): DeviceState {
  const pt = info.ProductType ?? null;
  // Friendly name for the list: map (e.g. "iPhone 15") → phone's own name →
  // ProductType. The list shows `model`, so it must be readable there, not "iPhone15,4".
  const name = (pt && MODEL_NAMES[pt]) ?? info.DeviceName ?? pt;
  return {
    serial: udid,
    status: 'online',
    providerId: config.PROVIDER_ID,
    platform: 'ios',
    apiBaseUrl: API_BASE_URL,
    streamUrl: `${API_BASE_URL}/devices/${udid}/mjpeg`,
    ...(config.AUDIO_ENABLED ? { audioStreamUrl: audioStreamUrlFor(udid) } : {}),
    ...(isVideoRunning(udid) ? { videoStreamUrl: videoStreamUrlFor(udid) } : {}),
    properties: {
      model: name,
      manufacturer: 'Apple',
      marketName: name,
      sdkVersion: null,
      osVersion: info.ProductVersion ?? null,
      abi: info.CPUArchitecture ?? 'arm64',
      displayWidth: size?.width ?? null,
      displayHeight: size?.height ?? null,
      // iPad → tablet; everything else (iPhone) → phone. ProductType "iPadX,Y" vs "iPhoneX,Y".
      formFactor: pt?.startsWith('iPad') ? 'tablet' : 'phone',
    },
    timestamp: Date.now(),
  };
}

// --- Per-phone WDA lifecycle (forward + health + auto-restart) ---
const wdaProcesses = new Map<string, ChildProcess>();
const restarting = new Set<string>();
const unhealthyStreak = new Map<string, number>();
const lastStart = new Map<string, number>();
/** Runs of restarts where WDA didn't come up — drives the exponential backoff. */
const failedRestarts = new Map<string, number>();
const mjpegConfigured = new Set<string>();
/**
 * Live MJPEG viewers per phone (to cut off on session release — analog of
 * Android's `rozlaczWidzow`). `res` is the stream to the browser, `up` is the
 * upstream from WDA; on disconnect we destroy both.
 */
const mjpegViewers = new Map<string, Set<{ res: http.ServerResponse; up: http.ClientRequest }>>();
/** Ongoing screen recordings (ffmpeg from MJPEG → MP4) per phone. */
const recordings = new Map<string, { proc: ChildProcess; path: string }>();
/** Live syslog tail per phone: process + buffer of lines with sequence numbers. */
const syslogs = new Map<string, {
  proc: ChildProcess;
  buffer: { seq: number; line: string }[];
  nextSeq: number;
  lastPoll: number;
}>();

/**
 * Persistent WDA session per phone — needed for commands WDA exposes only per
 * session (pressButton, orientation, appium/settings). Created once and kept; on
 * WDA restart we clear it (restartWda), since the id stops being valid.
 */
const sessions = new Map<string, string>();
async function wdaSession(udid: string): Promise<string | null> {
  const ist = sessions.get(udid);
  if (ist) return ist;
  const p = portsFor(udid);
  try {
    const j: any = await fetch(`http://127.0.0.1:${p.wda}/session`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capabilities: {} }), signal: AbortSignal.timeout(8000),
    }).then((r) => r.json());
    const sid = j.sessionId ?? j.value?.sessionId ?? null;
    if (sid) sessions.set(udid, sid);
    return sid;
  } catch {
    return null;
  }
}

/** POST to a WDA session endpoint; on an expired session it refreshes the id and retries once. */
async function wdaSessionRequest(udid: string, path: string, body: unknown): Promise<any> {
  return postWdaCommand({
    baseUrl: `http://127.0.0.1:${portsFor(udid).wda}`,
    path: path, body,
    session: () => wdaSession(udid), resetSession: () => { sessions.delete(udid); },
  });
}

/**
 * Touch via WDA's W3C /actions — the proven, reliable path. The custom FastInput
 * agent (XCTest event synthesis) is unverified v0 and doesn't reach the UI
 * reliably; WDA actions actuate on iOS 18 and iOS 27 alike. Coordinates are in the
 * CURRENT UI orientation (what the web/MJPEG shows) — WDA handles rotation itself,
 * so no portrait conversion here (unlike the FastInput path).
 */
async function wdaPointer(udid: string, moves: Record<string, unknown>[]): Promise<void> {
  await wdaSessionRequest(udid, '/actions', {
    actions: [{ type: 'pointer', id: 'finger1', parameters: { pointerType: 'touch' }, actions: moves }],
  });
}

/** Hardware button: Home and the rest via WDA. */
async function pressButton(udid: string, button: string | number): Promise<void> {
  if (button === 0 || button === 'home') {
    // /wda/homescreen is session-LESS in WDA (session-scoped → 404).
    await fetch(`http://127.0.0.1:${portsFor(udid).wda}/wda/homescreen`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: '{}', signal: AbortSignal.timeout(8000),
    });
    return;
  }
  if (button === 'lock') { await wdaSessionRequest(udid, '/wda/lock', {}); return; }
  if (button === 'volumeUp' || button === 'volumeDown') {
    await wdaSessionRequest(udid, '/wda/pressButton', { name: button });
    return;
  }
  throw new Error(`unknown button: ${button}`);
}

/** WDA settings (process-global) — once after startup and after every WDA restart. */
async function configureMjpeg(udid: string): Promise<void> {
  if (mjpegConfigured.has(udid)) return;
  const sid = await wdaSession(udid);
  if (!sid) return;
  const p = portsFor(udid);
  try {
    await fetch(`http://127.0.0.1:${p.wda}/session/${sid}/appium/settings`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: wdaSettings(config) }), signal: AbortSignal.timeout(8000),
    });
    mjpegConfigured.add(udid);
    log.info({ udid, fps: config.MJPEG_FRAMERATE }, 'MJPEG settings bumped');
  } catch {
    // we'll try again on the next cycle
  }
}


// go-ios: userspace tunnel (no root) — one agent for all phones.
const GOIOS_ENV = { ...process.env, ENABLE_GO_IOS_AGENT: 'user' };
const accessibility = new IosAccessibility(GOIOS_ENV);
const currentInfo = cachedIosInfo(async (serial: string) => {
  const info = await readIosDeviceInfo(serial, GOIOS_ENV);
  if (info.missingSections.length === 3) throw new Error('Failed to read iOS information');
  return info;
});

async function ensureTunnel(): Promise<void> {
  // We check liveness BY THE AGENT PORT (60105), not the process object —
  // proc.killed is only for our own kill(), and the tunnel can die on its own.
  if (await isPortBusy(60105)) {
    // After the phone re-enumerates (USB switch, replug) the agent can keep a dead
    // entry: a port it reports, nothing listening. runwda then fails forever.
    const stale = await staleTunnelPorts(isPortBusy).catch(() => []);
    if (stale.length === 0) return;
    log.warn({ stale }, 'go-ios tunnel lists a dead port — restarting the tunnel agent');
    try { execSync('pkill -f "ios tunnel start"'); } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  log.info('starting the go-ios userspace tunnel');
  // An unhandled 'error' (e.g. go-ios not installed: spawn ENOENT) kills the
  // whole provider; log it and let the next check retry.
  spawn('ios', ['tunnel', 'start', '--userspace'], { stdio: 'ignore', env: GOIOS_ENV })
    .on('error', (err) => log.error({ err: err.message }, 'go-ios tunnel failed to start (is `ios` on PATH?)'));
  await new Promise((r) => setTimeout(r, 4000));
}

/** Whether the WDA runner is installed on the phone (for launcher selection). */
async function isWdaInstalled(udid: string): Promise<boolean> {
  try {
    const { stdout } = await exec('ios', ['apps', '--udid', udid], { env: GOIOS_ENV });
    // A definite "no" only when the app list came back and the runner is missing.
    return stdout.includes(config.WDA.testRunnerBundle);
  } catch {
    // On error (e.g. a flaky tunnel/RSD) — conservatively assume the runner is
    // present, so we don't fire the heavy xcodebuild needlessly. A new phone lands
    // here in the next cycle with a working tunnel and installs itself (zero-touch).
    return true;
  }
}

function isPortBusy(port: number): Promise<boolean> {
  return new Promise((r) => {
    const s = new net.Socket();
    s.setTimeout(600);
    s.once('connect', () => { s.destroy(); r(true); });
    s.once('timeout', () => { s.destroy(); r(false); });
    s.once('error', () => r(false));
    s.connect(port, '127.0.0.1');
  });
}

async function ensureForward(udid: string): Promise<void> {
  const p = portsFor(udid);
  if (await isPortBusy(p.fastInput)) return;
  spawn('iproxy', [`${p.wda}:8100`, `${p.fastInput}:8300`, `${p.mjpeg}:9100`, '-u', udid], {
    stdio: 'ignore', detached: true,
  }).on('error', (err) => log.error({ udid, err: err.message }, 'iproxy failed to start (is libimobiledevice installed?)'))
    .unref();
  await new Promise((r) => setTimeout(r, 1500));
}

/** TWO-LAYER health: WDA HTTP responds AND the FastInput channel is alive. */
/**
 * WDA health = ONLY the HTTP `/status` response. That's the sole criterion for
 * restarting the runner — like Appium, which keeps WDA alive for weeks. Key: when
 * the phone locks (auto-lock), WDA `/status` STILL responds (the server lives), so
 * we do NOT restart — otherwise every lock triggered a restart → new XCTest →
 * "Enter passcode" prompt → loop. The input channel is checked separately
 * (reconnect, not restart).
 */
async function isWdaHealthy(udid: string): Promise<boolean> {
  const p = portsFor(udid);
  return fetch(`http://127.0.0.1:${p.wda}/status`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.ok).catch(() => false);
}

/** Is the thin channel alive? Checked separately — on failure reconnect, not restart WDA. */
async function isFastInputHealthy(udid: string): Promise<boolean> {
  try {
    await (await clientFor(udid)).info();
    return true;
  } catch {
    return false;
  }
}

async function restartWda(udid: string): Promise<void> {
  if (restarting.has(udid)) return;
  restarting.add(udid);
  try {
    // Zero-touch: is the WDA runner on the phone? That decides the launcher.
    // go-ios `runwda` needs an installed runner — a new phone (or after an
    // uninstall) must first be built+installed via xcodebuild, which needs
    // WDA_TEAM. When the runner is present — lightweight go-ios.
    const installed = await isWdaInstalled(udid);
    const viaGoIos = config.LAUNCHER === 'go-ios' && installed;
    if (!viaGoIos && !config.WDA.team) {
      log.error({ udid, installed }, 'WDA not installed and no WDA_TEAM — cannot install (set WDA_TEAM)');
      return;
    }
    if (!viaGoIos && !fs.existsSync(config.WDA.project)) {
      throw new Error(`WDA project not found: ${config.WDA.project}. Set WDA_PROJECT in the local .env`);
    }
    log.warn({ udid, installed }, installed ? 'WDA unhealthy — restart' : 'WDA not installed — installing (zero-touch)');
    wdaProcesses.get(udid)?.kill();
    try { execFileSync('pkill', ['-f', `id=${udid}`], { stdio: 'pipe' }); } catch {}
    clients.delete(udid);
    sizes.delete(udid);
    mjpegConfigured.delete(udid); // new WDA process → configure MJPEG again
    sessions.delete(udid); // old WDA sessionId stops being valid
    await new Promise((r) => setTimeout(r, 1500));
    await ensureForward(udid);
    let proc: ChildProcess;
    if (viaGoIos) {
      await ensureTunnel();
      proc = spawn('ios', [
        'runwda', '--udid', udid,
        '--bundleid', config.WDA.testRunnerBundle,
        '--testrunnerbundleid', config.WDA.testRunnerBundle,
        '--xctestconfig', config.WDA.xctestConfig,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: GOIOS_ENV });
    } else {
      // No runner → `test` (build+install+run) provisions the device and uploads
      // WDA. When the runner is already there — the lighter `test-without-building`.
      const action = installed ? 'test-without-building' : 'test';
      proc = spawn('xcodebuild', [
        action, '-project', config.WDA.project, '-scheme', config.WDA.scheme,
        '-destination', `id=${udid}`, '-allowProvisioningUpdates',
        `DEVELOPMENT_TEAM=${config.WDA.team}`, `PRODUCT_BUNDLE_IDENTIFIER=${config.WDA.bundle}`,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
    }
    wdaProcesses.set(udid, proc);
    // Previously stdout/stderr were unread: a compile or signing error looked like
    // a multi-minute wait, followed by a false "WDA resumed".
    let logTail = '';
    const rememberLog = (buf: Buffer) => { logTail = (logTail + buf.toString()).slice(-6000); };
    proc.stdout?.on('data', rememberLog);
    proc.stderr?.on('data', rememberLog);
    proc.once('error', (err) => log.error({ udid, err: err.message }, 'Failed to start the WDA process'));
    proc.once('exit', (code, signal) => {
      if (code !== 0 && !signal) log.error({ udid, code, output: logTail }, 'WDA process exited with an error');
    });
    lastStart.set(udid, Date.now());
    // A fresh `xcodebuild test` builds+uploads — a longer budget than a normal boot.
    await waitForWda(
      `http://127.0.0.1:${portsFor(udid).wda}/status`,
      installed ? config.STARTUP_PERIOD : config.INSTALL_PERIOD,
      proc
    );
    log.info({ udid, launcher: viaGoIos ? 'go-ios' : 'xcodebuild', installed }, 'WDA resumed');
  } finally {
    restarting.delete(udid);
  }
}

/** When each phone's capture was started — WDA waits for it (see ensureWorker). */
const videoStartedAt = new Map<string, number>();
const VIDEO_FIRST_MS = 20_000;

/**
 * The capture's USB switch just dropped the tunnel and the runner: rebuild both
 * now instead of waiting out the backoff.
 */
function afterUsbSwitch(udid: string): void {
  setTimeout(() => {
    void (async () => {
      unhealthyStreak.set(udid, 0);
      failedRestarts.set(udid, 0);
      if (config.LAUNCHER === 'go-ios') await ensureTunnel().catch(() => {});
      await restartWda(udid).catch((e) => log.error({ udid, err: (e as Error).message }, 'WDA restart after USB switch'));
    })();
  }, 4000).unref();
}

async function ensureWorker(udid: string): Promise<void> {
  // The capture goes FIRST: its USB switch would kill a runner started before it.
  if (config.VIDEO_ENABLED && videoAvailable()) {
    if (!videoStartedAt.has(udid)) {
      videoStartedAt.set(udid, Date.now());
      startVideo(udid, config.AUDIO_UNIQUE_IDS[udid] ?? null, () => afterUsbSwitch(udid));
    }
    if (!isVideoRunning(udid) && Date.now() - videoStartedAt.get(udid)! < VIDEO_FIRST_MS) return;
  }
  await ensureForward(udid);
  // A healthy WDA (HTTP /status) resets the counters — including backoff.
  if (await isWdaHealthy(udid)) {
    unhealthyStreak.set(udid, 0);
    failedRestarts.set(udid, 0);
    // Input channel separately: when it died (e.g. socket dropped or screen locked),
    // we tear down the client — reconnect on the next command — but WDA stays alive.
    if (!(await isFastInputHealthy(udid))) clients.get(udid)?.close();
    return;
  }
  // Gap between attempts: STARTUP_PERIOD (boot grace), then after a run of failed
  // restarts it grows exponentially up to BACKOFF_MAX_MS. A locked phone (WDA won't
  // come up) gets an attempt e.g. every 15 min instead of every ~90 s — ending the
  // restart loop, the "Enter passcode (XCTest)" spam, and CPU churn.
  const failedCount = failedRestarts.get(udid) ?? 0;
  const minGap = Math.min(config.BACKOFF_MAX_MS, config.STARTUP_PERIOD * 2 ** failedCount);
  if (Date.now() - (lastStart.get(udid) ?? 0) < minGap) return;
  const n = (unhealthyStreak.get(udid) ?? 0) + 1;
  unhealthyStreak.set(udid, n);
  if (n >= 2) {
    unhealthyStreak.set(udid, 0);
    failedRestarts.set(udid, failedCount + 1); // another failed attempt; a healthy WDA will reset it
    if (failedCount >= 2) log.warn({ udid, failedRestarts: failedCount + 1, backoffMs: minGap }, 'WDA persistently won\'t come up — backoff (phone locked? enter/remove passcode)');
    await restartWda(udid);
  }
}

// --- Redis: registration into the pool ---
const redis = new Redis(config.REDIS_URL);

let recordingActive = false;
async function register(): Promise<void> {
  if (recordingActive) return;
  recordingActive = true;
  try {
    let list: string[];
    try {
      list = await listDevices();
    } catch (e) {
      log.error({ err: (e as Error).message }, 'ios list failed');
      return;
    }
    const now = Date.now();
    const active: string[] = [];
    for (const udid of list) {
      const skipUntil = skipped.get(udid);
      if (skipUntil !== undefined && now < skipUntil) continue; // skipped, still within the window
      try {
        const info = await deviceInfo(udid);
        if (skipped.delete(udid)) log.info({ udid }, 'phone returned — resuming service');
        const details = await currentInfo(udid).catch(() => null);
        const state: DeviceState = { ...buildState(udid, info, await sizeFor(udid)),
          ...(details ? { health: iosHealthSummary(details) } : {}),
        };
        const json = JSON.stringify(state);
        await redis.publish('mdf:device:state', json);
        await redis.publish('mdf:device:heartbeat', json);
        await redis.hset(`mdf:device:${udid}`, 'state', json);
        await redis.expire(`mdf:device:${udid}`, config.SNAPSHOT_TTL);
        active.push(udid);
        void configureMjpeg(udid); // bump MJPEG fps once WDA comes up
      } catch (e) {
        const msg = (e as Error).message;
        if (isPairingError(msg)) {
          if (!skipped.has(udid)) log.warn({ udid }, 'phone unpaired/unreachable — skipping (retry in a few minutes)');
          skipped.set(udid, now + SKIP_WINDOW_MS);
        } else {
          log.error({ udid, err: msg }, 'registration failed');
        }
      }
    }
    // Only serviceable phones enter the WDA lifecycle (and the /health counter).
    for (const gone of allUdids.filter((u) => !active.includes(u))) {
      stopVideo(gone);
      videoStartedAt.delete(gone);
    }
    allUdids = active;
    // Provider-level heartbeat: the server's health view sees this provider even
    // with zero devices, and learns its config (e.g. WDA auto-install disabled).
    try {
      const warnings: string[] = [];
      if (!config.WDA.team) warnings.push('wda_team_unset');
      const snapshot = JSON.stringify({
        providerId: config.PROVIDER_ID, platform: 'ios', version: buildInfo.version,
        commit: buildInfo.commit, deviceCount: active.length, warnings, lastSeen: Date.now(),
      });
      const ttl = Math.max(30, Math.ceil((config.HEARTBEAT_MS / 1000) * 3));
      await redis.sadd('mdf:providers', config.PROVIDER_ID);
      await redis.set(`mdf:provider:${config.PROVIDER_ID}`, snapshot);
      await redis.set(`mdf:provider:${config.PROVIDER_ID}:alive`, '1', 'EX', ttl);
    } catch (e) { log.warn({ err: (e as Error).message }, 'provider heartbeat failed'); }
  } finally { recordingActive = false; }
}

// --- HTTP API (the server forwards iOS commands here) ---
function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((r) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => { try { r(JSON.parse(d || '{}')); } catch { r({}); } });
  });
}

/** Keeps one live `ios syslog` per phone and pushes lines into the buffer. */
function ensureSyslog(udid: string) {
  const ist = syslogs.get(udid);
  if (ist) { ist.lastPoll = Date.now(); return ist; }
  const proc = spawn('ios', ['syslog', '--udid', udid], { stdio: ['ignore', 'pipe', 'ignore'], env: GOIOS_ENV });
  const s = { proc, buffer: [] as { seq: number; line: string }[], nextSeq: 1, lastPoll: Date.now() };
  let remainder = '';
  proc.stdout!.on('data', (d) => {
    remainder += d.toString();
    const parts = remainder.split('\n');
    remainder = parts.pop() ?? '';
    for (const c of parts) {
      if (!c.trim()) continue;
      let line = c;
      try { line = JSON.parse(c).msg ?? c; } catch { /* raw line */ }
      s.buffer.push({ seq: s.nextSeq++, line });
    }
    if (s.buffer.length > 3000) s.buffer.splice(0, s.buffer.length - 2000); // bounded buffer
  });
  proc.on('exit', () => { if (syslogs.get(udid) === s) syslogs.delete(udid); });
  proc.on('error', (err) => {
    log.error({ udid, err: err.message }, 'ios syslog failed to start');
    if (syslogs.get(udid) === s) syslogs.delete(udid);
  });
  syslogs.set(udid, s);
  return s;
}

// Auto-cleanup: kill a tail not polled for >30 s (closed tab/pane).
setInterval(() => {
  const now = Date.now();
  for (const [udid, s] of syslogs) {
    if (now - s.lastPoll > 30_000) { s.proc.kill('SIGKILL'); syslogs.delete(udid); }
  }
}, 10_000).unref();

const api = http.createServer(async (req, res) => {
  const url = req.url ?? '';
  if (!allowedPeer(req.socket.remoteAddress, req.method, url)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'The provider API only answers this machine', code: 'provider_local_only' }));
  }
  if (url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', providerId: config.PROVIDER_ID, devices: allUdids.length }));
  }
  // Session action log — contract matching the server (like the Android provider).
  const startMatch = url.match(/^\/devices\/([^/?]+)\/recording\/start$/);
  if (startMatch && req.method === 'POST') {
    const b = await readBody(req);
    startRecording(startMatch[1], String(b.sessionId), Boolean(b.redact));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }
  const stopMatch = url.match(/^\/devices\/([^/?]+)\/recording\/stop$/);
  if (stopMatch && req.method === 'POST') {
    const b = await readBody(req);
    const result = await stopRecording(stopMatch[1], String(b.sessionId));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ result }));
  }
  // sessionId is a UUID — validation guards against path traversal.
  const journal = url.match(/^\/artifacts\/actions\/([0-9a-fA-F-]{36})$/);
  if (journal && req.method === 'GET') {
    const buf = readActionLog(journal[1]);
    if (!buf) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Length': buf.length });
    return res.end(buf);
  }
  // iOS crashes: NDJSON artifact (decompressed), plus listing/collecting via go-ios.
  const crashArt = url.match(/^\/artifacts\/crash\/([0-9a-fA-F-]{36})$/);
  if (crashArt && req.method === 'GET') {
    const buf = czytajArtefaktCrash(crashArt[1]);
    if (!buf) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Length': buf.length });
    return res.end(buf);
  }
  const crashList = url.match(/^\/devices\/([^/?]+)\/crash\/list$/);
  if (crashList && req.method === 'GET') {
    const reports = await listReports(crashList[1]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ reports }));
  }
  const crashCol = url.match(/^\/devices\/([^/?]+)\/crash\/collect$/);
  if (crashCol && req.method === 'POST') {
    const b = await readBody(req);
    const result = await collectCrashes(crashCol[1], String(b.sessionId), Array.isArray(b.baseline) ? b.baseline.map(String) : []);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(result));
  }
  if (url === '/artifacts/prune' && req.method === 'POST') {
    const b = await readBody(req);
    prune(Number(b.days ?? 30));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }
  const mj = url.match(/^\/devices\/([^/?]+)\/mjpeg(?:\?|$)/);
  if (mj && req.method === 'GET') {
    const udid = mj[1];
    // Preview only for the session holder: a one-time ticket (same as audio and
    // the Android stream). Without it an old/foreign window would still see the
    // screen after the phone is released — and the app shows login data there.
    // `<img>` fetches a fresh ticket on each (re)connect; getdel = one-time.
    const ticket = new URL(url, 'http://x').searchParams.get('ticket');
    const owner = ticket ? await redis.getdel(`mdf:stream-ticket:${ticket}`).catch(() => null) : null;
    if (owner !== udid) { res.writeHead(403); return res.end(); }
    const up = http.get({ host: '127.0.0.1', port: portsFor(udid).mjpeg, path: '/' }, (r) => {
      res.writeHead(200, r.headers); r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    const viewer = { res, up };
    const collection = mjpegViewers.get(udid) ?? new Set();
    collection.add(viewer); mjpegViewers.set(udid, collection);
    const cleanup = () => { collection.delete(viewer); up.destroy(); };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }
  // Cuts off stream viewers (video + audio) on session release — the server calls
  // this in teardown (analog of Android's /stream/disconnect).
  const sd = url.match(/^\/devices\/([^/?]+)\/stream\/disconnect$/);
  if (sd && req.method === 'POST') {
    const udid = sd[1];
    const collection = mjpegViewers.get(udid);
    let n = 0;
    if (collection) {
      for (const w of collection) { try { w.res.destroy(); } catch { /* already closed */ } try { w.up.destroy(); } catch { /* same */ } n++; }
      collection.clear();
    }
    stopAudio(udid); // kill the audio helper (WS listeners also get the end)
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ disconnected: n }));
  }
  // Clipboard clearing (best-effort) — works when WDA is in the foreground; hence
  // the server reports the truth (clipboardCleared true only on 200).
  const cc = url.match(/^\/devices\/([^/?]+)\/clipboard\/clear$/);
  if (cc && req.method === 'POST') {
    try {
      await wdaSessionRequest(cc[1], '/wda/setPasteboard', { content: '', contentType: 'plaintext' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
    }
  }
  // Screenshot (WDA base64 PNG → bytes) — for saving, alongside the live MJPEG.
  const ss = url.match(/^\/devices\/([^/]+)\/screenshot$/);
  if (ss && req.method === 'GET') {
    try {
      const p = portsFor(ss[1]);
      const j: any = await fetch(`http://127.0.0.1:${p.wda}/screenshot`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
      const png = Buffer.from(String(j.value ?? j), 'base64');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
      return res.end(png);
    } catch { res.writeHead(502); return res.end(); }
  }
  // Device info (the "Device" tab) — go-ios info+battery+disk.
  const infoMatch = url.match(/^\/devices\/([^/]+)\/info$/);
  if (infoMatch && req.method === 'GET') {
    const details = await currentInfo(infoMatch[1], true).catch(() => null);
    if (!details) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Nie udało się odczytać informacji o urządzeniu', code: 'info_unavailable' }));
    }
    if (details.missingSections.length) log.warn({ serial: infoMatch[1], sections: details.missingSections }, 'Incomplete iOS info read');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ...details,
      marketName: (details.productType && MODEL_NAMES[details.productType]) || details.deviceName || null,
    }));
  }

  const a11y = url.match(/^\/devices\/([^/?]+)\/accessibility$/);
  if (a11y && (req.method === 'GET' || req.method === 'POST')) {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      let state;
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (!body || typeof body.voiceOver !== 'boolean' || Object.keys(body).some(key => key !== 'voiceOver')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Wymagany jest stan voiceOver: true albo false' }));
        }
        state = await accessibility.set(a11y[1], body.voiceOver, controller.signal);
      } else state = await accessibility.get(a11y[1]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(state));
    } catch (err) {
      log.warn({ err, serial: a11y[1] }, 'Failed to read or change VoiceOver');
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Nie udało się potwierdzić stanu VoiceOver', code: 'accessibility_unavailable' }));
    }
  }

  // User app list (the Apps tab) — go-ios apps, without the WDA runner.
  const ap = url.match(/^\/devices\/([^/?]+)\/apps$/);
  if (ap && req.method === 'GET') {
    try {
      const { stdout } = await exec('ios', ['apps', '--udid', ap[1]], { env: GOIOS_ENV, maxBuffer: 16 * 1024 * 1024 });
      const list = (JSON.parse(stdout) as any[])
        // XCUITest runners (`.xctrunner`: our WDA and leftovers from experiments) are
        // infrastructure, not apps to test — we don't show them in the list.
        .filter((a) => { const b = a.CFBundleIdentifier ?? ''; return b && !b.endsWith('.xctrunner'); })
        .map((a) => ({
          bundle: a.CFBundleIdentifier,
          name: a.CFBundleDisplayName ?? a.CFBundleName ?? a.CFBundleIdentifier,
          version: a.CFBundleShortVersionString ?? null,
        }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ apps: list }));
    } catch { res.writeHead(502); return res.end(); }
  }
  // .ipa install — raw stream (octet-stream) to a temp file, then `ios install`.
  // Simpler than multipart in a raw HTTP server.
  const ins = url.match(/^\/devices\/([^/?]+)\/install/);
  if (ins && req.method === 'POST') {
    const u = ins[1];
    const name = (new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? 'app.ipa').replace(/[^\w.-]/g, '_');
    const tmp = `${os.tmpdir()}/mdf-ios-${Date.now()}-${name}`;
    try {
      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(tmp);
        req.pipe(ws);
        ws.on('finish', () => resolve());
        ws.on('error', reject);
        req.on('error', reject);
      });
      await exec('ios', ['install', `--path=${tmp}`, '--udid', u], { env: GOIOS_ENV, maxBuffer: 64 * 1024 * 1024 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (e as Error).message }));
    } finally {
      fs.promises.unlink(tmp).catch(() => {});
    }
    return;
  }
  // Screen recording: ffmpeg consumes MJPEG → MP4 (no adb screenrecord on iOS).
  const recStart = url.match(/^\/devices\/([^/?]+)\/record\/start$/);
  if (recStart && req.method === 'POST') {
    const u = recStart[1];
    if (!recordings.has(u)) {
      const p = portsFor(u);
      const path = `${os.tmpdir()}/mdf-ios-rec-${u}-${Date.now()}.mp4`;
      const proc = spawn('ffmpeg', [
        '-y', '-f', 'mjpeg', '-i', `http://127.0.0.1:${p.mjpeg}/`,
        '-t', String(config.RECORD_MAX_SEC), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path,
      ], { stdio: ['ignore', 'ignore', 'ignore'] });
      proc.on('error', (err) => log.error({ udid: u, err: err.message }, 'ffmpeg failed to start (recording)'));
      recordings.set(u, { proc, path: path });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, maxDuration: config.RECORD_MAX_SEC }));
  }
  const recStop = url.match(/^\/devices\/([^/?]+)\/record\/stop$/);
  if (recStop && req.method === 'POST') {
    const n = recordings.get(recStop[1]);
    if (!n) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'nie nagrywa' })); }
    recordings.delete(recStop[1]);
    try {
      if (n.proc.exitCode === null) {
        // SIGINT finalizes the MP4 (moov atom); SIGKILL after 8 s as a safeguard.
        await new Promise<void>((resolve) => {
          const t = setTimeout(() => { n.proc.kill('SIGKILL'); resolve(); }, 8000);
          n.proc.once('exit', () => { clearTimeout(t); resolve(); });
          n.proc.kill('SIGINT');
        });
      }
      const buf = await fs.promises.readFile(n.path);
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': buf.length });
      res.end(buf);
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (e as Error).message }));
    } finally {
      fs.promises.unlink(n.path).catch(() => {});
    }
    return;
  }
  // Abort a recording without transferring the file — for cleanup on session release.
  const recAbort = url.match(/^\/devices\/([^/?]+)\/record\/abort$/);
  if (recAbort && req.method === 'POST') {
    const n = recordings.get(recAbort[1]);
    if (n) {
      recordings.delete(recAbort[1]);
      n.proc.kill('SIGKILL');
      fs.promises.unlink(n.path).catch(() => {});
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }
  // System logs — a live tail. The provider keeps one `ios syslog` per phone with
  // a buffer; the browser polls for new lines by sequence. iOS has no history
  // buffer, so you only see from when the tail started.
  const syslogMatch = url.match(/^\/devices\/([^/?]+)\/syslog\/tail(?:\?|$)/);
  if (syslogMatch && req.method === 'GET') {
    const s = ensureSyslog(syslogMatch[1]);
    const after = Number(new URL(req.url ?? '', 'http://x').searchParams.get('after') ?? '0');
    const fresh = after ? s.buffer.filter((x) => x.seq > after) : s.buffer.slice(-200);
    const last = s.buffer.length ? s.buffer[s.buffer.length - 1].seq : after;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ lines: fresh.map((x) => x.line), seq: last }));
  }
  // UI tree (inspector) — WDA source in JSON.
  const src = url.match(/^\/devices\/([^/]+)\/source$/);
  if (src && req.method === 'GET') {
    try {
      const p = portsFor(src[1]);
      const j: any = await fetch(`http://127.0.0.1:${p.wda}/source?format=json`, { signal: AbortSignal.timeout(WDA_SOURCE_TIMEOUT_MS) }).then((r) => r.json());
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(j.value ?? j));
    } catch (e) {
      return sourceError(res, e);
    }
  }
  // Accessibility audit of the current screen — shared WCAG engine (WDA tree + screenshot).
  const aa = url.match(/^\/devices\/([^/]+)\/a11y-audit$/);
  if (aa && req.method === 'GET') {
    try {
      const p = portsFor(aa[1]);
      const [srcJson, ssJson] = await Promise.all([
        fetch(`http://127.0.0.1:${p.wda}/source?format=json`, { signal: AbortSignal.timeout(WDA_SOURCE_TIMEOUT_MS) }).then((r) => r.json()),
        fetch(`http://127.0.0.1:${p.wda}/screenshot`, { signal: AbortSignal.timeout(WDA_SOURCE_TIMEOUT_MS) }).then((r) => r.json()).catch(() => null),
      ]);
      const nodes = buildNodes((srcJson as any).value ?? srcJson);
      const screenshot = ssJson ? String((ssJson as any).value ?? ssJson) : null;
      const image = screenshot ? decodePng(Buffer.from(screenshot, 'base64')) : null;
      const result = auditScreen(nodes, image);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        ...result, pkg: null, screenshot: screenshot,
        imageWidth: image?.width ?? null, imageHeight: image?.height ?? null,
      }));
    } catch (e) {
      return sourceError(res, e);
    }
  }
  // Accessibility navigation (Inspector service): next/prev/first/last/activate/off.
  const ax = url.match(/^\/devices\/([^/]+)\/ax-nav$/);
  if (ax && req.method === 'POST') {
    const b = await readBody(req);
    const action = String(b.action ?? '') as AxAction;
    if (!AX_ACTIONS.includes(action)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unknown action', code: 'invalid_action' }));
    }
    if (action === 'off') { stopAxNav(ax[1]); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true })); }
    if (action === 'activate') {
      // Tap the focused element through WDA (find by identifier/label, then click).
      const predicate = activationPredicate(focusedElement(ax[1]));
      if (!predicate) { res.writeHead(409, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'no element in focus', code: 'ax_nav_failed' })); }
      try {
        const found: any = await wdaSessionRequest(ax[1], '/element', { using: 'predicate string', value: predicate });
        const id = found?.value?.ELEMENT ?? found?.value?.['element-6066-11e4-a52e-4f735466cecf'];
        if (!id) throw new Error('element not found');
        await wdaSessionRequest(ax[1], `/element/${id}/click`, {});
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: (e as Error).message, code: 'ax_nav_failed' }));
      }
    }
    const r = await axNav(ax[1], action, GOIOS_ENV);
    res.writeHead(r.ok ? 200 : 502, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(r.ok ? { description: r.description ?? '' } : { error: r.error, code: 'ax_nav_failed' }));
  }
  const m = url.match(/^\/devices\/([^/]+)\/(tap|swipe|press|input|button|orientation|launch|uninstall|openurl|key)$/);
  if (!m || req.method !== 'POST') { res.writeHead(404); return res.end(); }
  const [, serial, cmd] = m;
  try {
    const b = await readBody(req);
    noteInput(serial); // no action-log tree fetch competes with this gesture
    if (cmd === 'tap') {
      await wdaPointer(serial, [
        { type: 'pointerMove', duration: 0, x: b.x, y: b.y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ]);
    } else if (cmd === 'swipe') {
      await wdaPointer(serial, [
        { type: 'pointerMove', duration: 0, x: b.x1, y: b.y1 },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: b.ms ?? 200, x: b.x2, y: b.y2 },
        { type: 'pointerUp', button: 0 },
      ]);
    } else if (cmd === 'press') {
      await wdaPointer(serial, [
        { type: 'pointerMove', duration: 0, x: b.x, y: b.y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: b.ms ?? 600 },
        { type: 'pointerUp', button: 0 },
      ]);
    }
    else if (cmd === 'input') await wdaSessionRequest(serial, '/wda/keys', { value: [b.text ?? ''] }); // FastInput TEXT doesn't type on iOS — WDA keys does
    else if (cmd === 'button') await pressButton(serial, b.button ?? 0);
    else if (cmd === 'orientation') await wdaSessionRequest(serial, '/orientation', { orientation: b.orientation });
    else if (cmd === 'launch') await exec('ios', ['launch', b.bundle, '--udid', serial], { env: GOIOS_ENV });
    else if (cmd === 'uninstall') {
      if (typeof b.bundle !== 'string' || !b.bundle) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Brak identyfikatora aplikacji' }));
      }
      if (isProtectedIosApp(b.bundle, config.WDA)) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Aplikacja WDA jest chroniona', code: 'protected_app' }));
      }
      await exec('ios', ['uninstall', b.bundle, '--udid', serial], { env: GOIOS_ENV });
    }
    else if (cmd === 'openurl') await wdaSessionRequest(serial, '/url', { url: b.url }); // WDA opens it in Safari
    else if (cmd === 'key') {
      // Special key via the W3C Actions API — /wda/keys would type the PUA char
      // literally (on iOS it renders as an old emoji), whereas actions interprets
      // it as an ACTION (backspace/enter/arrows).
      await wdaSessionRequest(serial, '/actions', {
        actions: [{ type: 'key', id: 'kbd', actions: keyActions(String(b.key ?? ''), b.modifiers) }],
      });
    }
    // Action log (no-op when not recording). We skip farm commands (orientation,
    // launch/uninstall/openurl) — those aren't tester actions.
    // The reply goes out first: the action log must never delay the gesture.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    if (isRecording(serial)) {
      try {
        const size = await sizeFor(serial).catch(() => null);
        const width = size?.width, height = size?.height;
        if (cmd === 'tap') recordAction(serial, { type: 'tap', x: b.x, y: b.y, width, height });
        else if (cmd === 'press') recordAction(serial, { type: 'press', x: b.x, y: b.y, width, height });
        else if (cmd === 'swipe') recordAction(serial, { type: 'swipe', x: b.x1, y: b.y1, x2: b.x2, y2: b.y2, width, height });
        else if (cmd === 'input') recordAction(serial, { type: 'text', text: b.text });
        else if (cmd === 'button') recordAction(serial, { type: 'key', key: String(b.button ?? 'home') });
        else if (cmd === 'key') recordAction(serial, { type: 'key', key: [...(Array.isArray(b.modifiers) ? b.modifiers : []), String(b.key)].join('+') });
      } catch {
        // the action log is an add-on — the gesture already succeeded
      }
    }
  } catch (e) {
    log.warn({ serial, cmd, err: e }, 'iOS command rejected');
    if (cmd === 'orientation' && isRotationRefused(e)) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'iOS odmówił zmiany orientacji ekranu', code: 'rotation_unavailable' }));
    }
    if (cmd === 'openurl' && isUrlNotHandled(e)) {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'No app on the phone can open this address', code: 'url_not_handled' }));
    }
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: (e as Error).message }));
  }
});

// --- Start ---
async function main(): Promise<void> {
  // UI tree source for the action log — WDA /source (as in the Inspector).
  setTreeSource(async (udid) => {
    try {
      const p = portsFor(udid);
      const j: any = await fetch(`http://127.0.0.1:${p.wda}/source?format=json`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
      return (j.value ?? j) as WdaNode;
    } catch {
      return null;
    }
  });
  api.listen(config.API_PORT, () => log.info(`HTTP API on ${API_BASE_URL}`));
  // One WS server carries both the phone's audio and the fast video preview.
  if (config.AUDIO_ENABLED || config.VIDEO_ENABLED) startAudioWsServer(redis);
  await register();
  setInterval(() => void register(), config.HEARTBEAT_MS);

  if (config.LIFECYCLE) {
    const watchdog = async () => {
      // go-ios needs a live tunnel — the provider keeps it up (restart if it dies).
      if (config.LAUNCHER === 'go-ios') await ensureTunnel().catch(() => {});
      for (const udid of allUdids) {
        ensureWorker(udid).catch((e) => log.error({ udid, err: (e as Error).message }, 'worker'));
      }
    };
    void watchdog();
    setInterval(() => void watchdog(), config.LIFECYCLE_MS);
    log.info('WDA lifecycle enabled');
  }
  log.info({ providerId: config.PROVIDER_ID }, 'iOS provider started');
  if (!config.WDA.team) {
    log.warn('WDA_TEAM not set — WebDriverAgent auto-install is disabled; a device without WDA already installed will not come up (set WDA_TEAM in .env)');
  }
}

void main();
