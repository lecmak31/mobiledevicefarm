/**
 * iOS provider skeleton — registers phones into the farm pool via Redis.
 *
 * Discovers connected iPhones (go-ios), builds a `DeviceStateMessage` in EXACTLY
 * the schema the server expects (`device-subscriber.ts`), and publishes it on
 * the same channels as the Android provider:
 *   - `mdf:device:state`     — state snapshot (at startup and every heartbeat)
 *   - `mdf:device:heartbeat` — pulse
 *   - `mdf:device:<serial>`  — TTL snapshot (hset + expire 60 s), for recovery
 *
 * This way an iPhone lands in the SAME pool as Android phones — the server
 * doesn't distinguish providers, it listens on channels. A Phase 2 step from
 * notes/en/ios-support.md.
 *
 * NOTE: this is a skeleton to validate registration. It uses a minimal RESP
 * client (no dependencies) so it can run standalone. The final iOS provider will
 * move to ioredis and a full lifecycle (tunnel, WDA per phone, forwards) — like
 * worker.ts on Android.
 *
 * Known gaps (to be filled in):
 *   - streamUrl: iOS has no scrcpy stream; a placeholder for now.
 *   - platform: the server hardcodes 'android' (device-subscriber) — a separate
 *     fix so the iPhone shows up as iOS.
 *   - displayWidth/Height: null; the real size will come from WDA/agent later.
 *
 * Start:  REDIS_URL=redis://127.0.0.1:6380 PROVIDER_ID=ios-mac1 \
 *         node packages/ios-agent/host/ios-provider.mjs
 */

import net from 'node:net';
import http from 'node:http';
import { execFile, spawn, execSync } from 'node:child_process';
import { promisify } from 'node:util';
import { ThinInputClient } from './thin-input-client.mjs';

const exec = promisify(execFile);

/**
 * WDA config for launching it standalone per phone. Defaults match our fork;
 * overridable via env in the farm.
 */
const WDA = {
  project: process.env.WDA_PROJECT ?? `${process.env.HOME}/WebDriverAgent/WebDriverAgent.xcodeproj`,
  scheme: process.env.WDA_SCHEME ?? 'WebDriverAgentRunner',
  team: process.env.WDA_TEAM ?? '',
  bundle: process.env.WDA_BUNDLE ?? 'com.mobiledevicefarm.wda',
};

const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const PROVIDER_ID = process.env.PROVIDER_ID ?? 'ios-provider-1';
const HEARTBEAT_MS = 10_000;
const SNAPSHOT_TTL = 60;

// Provider HTTP API — the server forwards iOS device commands here.
const API_HOST = process.env.IOS_API_HOST ?? '127.0.0.1';   // address the server sees us at
const API_PORT = Number(process.env.IOS_API_PORT ?? 27905);
const API_BASE_URL = `http://${API_HOST}:${API_PORT}`;

/**
 * Host ports for a given phone (via iproxy/go-ios forward). Device-side is always
 * the same (FastInput 8300, MJPEG 9100); we distinguish them on the host.
 * Eventually the provider will allocate ports and set up forwards itself; for now
 * explicit maps matching iproxy.
 * Overridable via env FASTINPUT_PORTS / MJPEG_PORTS = "udid:port,udid:port".
 */
function pairPorts(env, defaults) {
  if (!env) return defaults;
  const m = {};
  for (const para of env.split(',')) {
    const [u, p] = para.split(':');
    if (u && p) m[u.trim()] = Number(p);
  }
  return m;
}
// The operator sets per-UDID port maps via env (FASTINPUT_PORTS / MJPEG_PORTS /
// WDA_PORTS = "udid:port,udid:port") — they depend on the host's specific
// devices, so no defaults in the code.
const FASTINPUT_PORTS = pairPorts(process.env.FASTINPUT_PORTS, {});
const MJPEG_PORTS = pairPorts(process.env.MJPEG_PORTS, {});
const WDA_PORTY = pairPorts(process.env.WDA_PORTS, {});

// Screen size (points) per phone — fetched once from the FastInput INFO channel.
const sizes = new Map();
async function sizeFor(serial) {
  if (sizes.has(serial)) return sizes.get(serial);
  try {
    const k = await clientFor(serial);
    const info = await k.info();
    const r = { width: Math.round(info.width), height: Math.round(info.height) };
    sizes.set(serial, r);
    return r;
  } catch {
    return null; // channel not ready yet — we'll retry on the next heartbeat
  }
}

// --- WDA lifecycle per phone: forwards + health + auto-restart ---
//
// Turns manual WDA/iproxy launching into a self-contained provider. Known trap:
// WDA/FastInput degrade over long runs and when the screen sleeps — so we check
// health in TWO LAYERS (WDA HTTP + FastInput channel) and restart WDA on a fault.
// Keep-awake: set Auto-Lock = Never on the phone (once); the provider adds
// self-healing on top.

const wdaProcesses = new Map();    // udid -> child_process (xcodebuild)
const restarting = new Set(); // udid currently restarting — no overlap
const unhealthyCount = new Map(); // udid -> consecutive unhealthy count (threshold before restart)
const lastStart = new Map();  // udid -> timestamp of last restart (startup grace period)
const STARTUP_PERIOD = 90_000;   // how long we give WDA to start up before calling it dead

function portBusy(port) {
  return new Promise((r) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => { s.destroy(); r(true); });
    s.on('error', () => r(false));
    s.setTimeout(600, () => { s.destroy(); r(false); });
  });
}

async function ensureForward(udid) {
  const fp = FASTINPUT_PORTS[udid], wp = WDA_PORTY[udid], mp = MJPEG_PORTS[udid];
  if (!fp || !wp || !mp) return;
  if (await portBusy(fp)) return; // already forwarded (manually or by us)
  spawn('iproxy', [`${wp}:8100`, `${fp}:8300`, `${mp}:9100`, '-u', udid], {
    stdio: 'ignore', detached: true,
  }).unref();
  await new Promise((r) => setTimeout(r, 1500));
}

/** TWO-LAYER health: WDA HTTP responds AND the FastInput channel is alive. */
async function wdaHealthy(udid) {
  const wp = WDA_PORTY[udid];
  if (!wp) return false;
  const httpOk = await fetch(`http://127.0.0.1:${wp}/status`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.ok).catch(() => false);
  if (!httpOk) return false;
  try {
    const k = await clientFor(udid);
    await k.info();  // throws on timeout — FastInput dead
    return true;
  } catch {
    return false;
  }
}

async function restartWda(udid) {
  if (!WDA.team) {
    console.error('[ios-provider] Missing WDA_TEAM — set the signing team before launching WDA');
    return;
  }
  if (restarting.has(udid)) return;
  restarting.add(udid);
  try {
    console.log(`[ios-provider] WDA ${udid} unhealthy — restarting`);
    const previous = wdaProcesses.get(udid);
    if (previous) { try { previous.kill(); } catch {} }
    try { execSync(`pkill -f "id=${udid}"`); } catch {}
    // drop the degraded client/size
    inputClients.delete(udid);
    sizes.delete(udid);
    await new Promise((r) => setTimeout(r, 1500));
    await ensureForward(udid);
    const proc = spawn('xcodebuild', [
      'test-without-building', '-project', WDA.project, '-scheme', WDA.scheme,
      '-destination', `id=${udid}`, '-allowProvisioningUpdates',
      `DEVELOPMENT_TEAM=${WDA.team}`, `PRODUCT_BUNDLE_IDENTIFIER=${WDA.bundle}`,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    wdaProcesses.set(udid, proc);
    lastStart.set(udid, Date.now());
    // Wait for readiness (FastInput listening) or give up after the startup period.
    await new Promise((res) => {
      const t = setTimeout(res, STARTUP_PERIOD);
      const h = (d) => {
        if (String(d).includes('listening on port')) { clearTimeout(t); res(); }
      };
      proc.stdout.on('data', h);
      proc.stderr.on('data', h);
    });
    console.log(`[ios-provider] WDA ${udid} back up`);
  } finally {
    restarting.delete(udid);
  }
}

/** Watches one phone: forward + healthy WDA (restart on fault). */
async function ensureWorker(udid) {
  await ensureForward(udid);
  if (await wdaHealthy(udid)) {
    unhealthyCount.set(udid, 0);
    return;
  }
  // WDA is still starting after a recent restart — don't interrupt startup.
  const proc = wdaProcesses.get(udid);
  if (proc && !proc.killed && Date.now() - (lastStart.get(udid) ?? 0) < STARTUP_PERIOD) {
    return;
  }
  // Two unhealthy in a row before we restart — otherwise a transient timeout
  // (e.g. under load) would kill healthy WDA.
  const n = (unhealthyCount.get(udid) ?? 0) + 1;
  unhealthyCount.set(udid, n);
  if (n >= 2) {
    unhealthyCount.set(udid, 0);
    await restartWda(udid);
  }
}

// Persistent input client per phone (connected lazily).
const inputClients = new Map();
async function clientFor(serial) {
  let k = inputClients.get(serial);
  if (k) return k;
  const port = FASTINPUT_PORTS[serial];
  if (!port) throw new Error(`no FastInput port for ${serial}`);
  k = new ThinInputClient({ host: '127.0.0.1', port });
  await k.connect();
  inputClients.set(serial, k);
  return k;
}

// --- Minimal RESP client (only what we need) ---
function connectRedis() {
  const u = new URL(REDIS_URL);
  const sock = net.createConnection({ host: u.hostname, port: Number(u.port || 6379) });
  sock.on('error', (e) => console.error('[ios-provider] Redis error:', e.message));
  return sock;
}
function command(sock, ...args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) {
    const b = Buffer.from(String(a));
    out += `$${b.length}\r\n${a}\r\n`;
  }
  sock.write(out);
}

// --- Device discovery via go-ios ---
async function deviceList() {
  const { stdout } = await exec('ios', ['list']);
  return JSON.parse(stdout).deviceList ?? [];
}
async function deviceInfo(udid) {
  const { stdout } = await exec('ios', ['info', '--udid', udid]);
  return JSON.parse(stdout);
}

/** ProductType (iPhone15,4) → friendly name, if we know it. */
const NAMES = {
  'iPhone15,4': 'iPhone 15', 'iPhone15,5': 'iPhone 15 Plus',
  'iPhone16,1': 'iPhone 15 Pro', 'iPhone16,2': 'iPhone 15 Pro Max',
  'iPhone17,3': 'iPhone 16', 'iPhone18,3': 'iPhone 17',
};

/** Builds a DeviceStateMessage compatible with device-subscriber.ts. */
function buildState(udid, info, size, status = 'online') {
  const pt = info.ProductType ?? null;
  return {
    serial: udid,
    status,
    providerId: PROVIDER_ID,
    platform: 'ios',
    apiBaseUrl: API_BASE_URL,
    // Interim video: MJPEG served by the provider (proxied from WDA). Eventually QVH.
    streamUrl: `${API_BASE_URL}/devices/${udid}/mjpeg`,
    properties: {
      model: pt,
      manufacturer: 'Apple',
      marketName: NAMES[pt] ?? info.DeviceName ?? null,
      sdkVersion: null,                    // an Android concept
      osVersion: info.ProductVersion ?? null,
      abi: info.CPUArchitecture ?? 'arm64',
      displayWidth: size?.width ?? null,
      displayHeight: size?.height ?? null,
      formFactor: 'phone',
    },
    timestamp: Date.now(),
  };
}

async function tick(sock) {
  let udids = [];
  try {
    udids = await deviceList();
  } catch (e) {
    console.error('[ios-provider] ios list failed:', e.message);
    return;
  }
  for (const udid of udids) {
    try {
      const info = await deviceInfo(udid);
      const size = await sizeFor(udid);
      const state = buildState(udid, info, size);
      const json = JSON.stringify(state);
      command(sock, 'PUBLISH', 'mdf:device:state', json);
      command(sock, 'PUBLISH', 'mdf:device:heartbeat', json);
      command(sock, 'HSET', `mdf:device:${udid}`, 'state', json);
      command(sock, 'EXPIRE', `mdf:device:${udid}`, String(SNAPSHOT_TTL));
      console.log(`[ios-provider] registered ${udid} (${state.properties.marketName}, iOS ${state.properties.osVersion})`);
    } catch (e) {
      console.error(`[ios-provider] ${udid} failed:`, e.message);
    }
  }
}

const sock = connectRedis();
sock.on('connect', async () => {
  console.log(`[ios-provider] connected to Redis (${REDIS_URL}), providerId=${PROVIDER_ID}`);
  await tick(sock);
  setInterval(() => void tick(sock), HEARTBEAT_MS);

  // Lifecycle: every 20 s make sure each phone has forwards and HEALTHY WDA;
  // on degradation (which we've seen) the provider restarts WDA itself.
  // Disable with WDA_LIFECYCLE=0 (e.g. when you run WDA manually).
  if (process.env.WDA_LIFECYCLE !== '0') {
    const watch = async () => {
      let udids = [];
      try { udids = await deviceList(); } catch { return; }
      for (const udid of udids) {
        ensureWorker(udid).catch((e) =>
          console.error(`[ios-provider] worker ${udid}: ${e.message}`)
        );
      }
    };
    void watch();
    setInterval(() => void watch(), 20_000);
  }
});

// --- Provider HTTP API (the server forwards iOS commands here) ---
function readBody(req) {
  return new Promise((r) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => { try { r(JSON.parse(d || '{}')); } catch { r({}); } });
  });
}

const api = http.createServer(async (req, res) => {
  // Interim video: GET /devices/:serial/mjpeg → proxy the MJPEG stream from WDA.
  const mj = req.url.match(/^\/devices\/([^/]+)\/mjpeg$/);
  if (mj && req.method === 'GET') {
    const port = MJPEG_PORTS[mj[1]];
    if (!port) { res.writeHead(404); return res.end(); }
    const up = http.get({ host: '127.0.0.1', port, path: '/' }, (r) => {
      res.writeHead(200, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.on('close', () => up.destroy());
    return;
  }
  const m = req.url.match(/^\/devices\/([^/]+)\/(tap|swipe|input|button)$/);
  if (!m || req.method !== 'POST') { res.writeHead(404); return res.end(); }
  const [, serial, cmd] = m;
  try {
    const b = await readBody(req);
    const k = await clientFor(serial);
    if (cmd === 'tap') k.tap(b.x, b.y);
    else if (cmd === 'swipe') k.swipe(b.x1, b.y1, b.x2, b.y2, b.ms ?? 200);
    else if (cmd === 'input') k.text(b.text ?? '');
    else if (cmd === 'button') k.button(b.button ?? 0);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e.message ?? e) }));
  }
});
api.listen(API_PORT, () => console.log(`[ios-provider] HTTP API on ${API_BASE_URL}`));
