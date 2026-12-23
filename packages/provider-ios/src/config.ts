import { hostname } from 'node:os';
import { loadEnv } from '@mdf/shared/load-env';

loadEnv(import.meta.url);

/** Map "udid:port,udid:port" → object; empty = defaults. */
function parsePorts(env: string | undefined): Record<string, number> {
  const m: Record<string, number> = {};
  if (!env) return m;
  for (const para of env.split(',')) {
    const [u, p] = para.split(':');
    if (u && p) m[u.trim()] = Number(p);
  }
  return m;
}

/** Map "udid:uniqueID,..." → object (string values, not numbers). */
function parseUniqueIds(env: string | undefined): Record<string, string> {
  const m: Record<string, string> = {};
  if (!env) return m;
  for (const para of env.split(',')) {
    const [u, id] = para.split(':');
    if (u && id) m[u.trim()] = id.trim();
  }
  return m;
}

export const config = {
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',

  /** iOS provider identity (the machine with the phones); constant per host. */
  PROVIDER_ID: process.env.PROVIDER_ID ?? `ios-${hostname()}`,

  /** Provider HTTP API address — the server forwards iOS commands here. */
  API_HOST: process.env.IOS_API_HOST ?? '127.0.0.1',
  // 28004+ are taken by successive Android streams, so the iOS API must sit outside them.
  API_PORT: parseInt(process.env.IOS_API_PORT ?? '27905', 10),

  HEARTBEAT_MS: parseInt(process.env.IOS_HEARTBEAT_MS ?? '10000', 10),
  SNAPSHOT_TTL: parseInt(process.env.IOS_SNAPSHOT_TTL ?? '60', 10),

  /**
   * MJPEG preview (interim image). WDA defaults to 10 fps — the provider bumps
   * it via appium/settings after WDA starts. Higher fps = smoother, but more
   * bandwidth/CPU per watched phone.
   */
  MJPEG_FRAMERATE: parseInt(process.env.MJPEG_FRAMERATE ?? '30', 10),
  MJPEG_QUALITY: parseInt(process.env.MJPEG_QUALITY ?? '35', 10),
  MJPEG_SCALING: parseInt(process.env.MJPEG_SCALING ?? '100', 10),

  /** Screen recording limit (ffmpeg from MJPEG → MP4) — a safety cap on length. */
  RECORD_MAX_SEC: parseInt(process.env.RECORD_MAX_SEC ?? '300', 10),

  /**
   * WDA lifecycle: the provider watches the forwards and health itself, restarting
   * on degradation. Can be disabled when you run WDA by hand.
   */
  LIFECYCLE: process.env.WDA_LIFECYCLE !== '0',
  LIFECYCLE_MS: parseInt(process.env.WDA_LIFECYCLE_MS ?? '20000', 10),
  STARTUP_PERIOD: parseInt(process.env.WDA_BOOT_MS ?? '90000', 10),
  /** Budget for zero-touch install (xcodebuild test builds+uploads WDA). */
  INSTALL_PERIOD: parseInt(process.env.WDA_INSTALL_MS ?? '360000', 10),
  /**
   * Upper gap between WDA restarts on persistent failure (backoff grows
   * exponentially from STARTUP_PERIOD). Protects a locked phone (passcode not
   * entered) from a restart loop: "Enter passcode (XCTest)" spam and CPU churn.
   * Default 15 min.
   */
  BACKOFF_MAX_MS: parseInt(process.env.WDA_BACKOFF_MAX_MS ?? '900000', 10),

  /**
   * WDA launcher:
   *  - 'go-ios' (default): `ios runwda` over a userspace tunnel — lightweight (~38 MB),
   *    no root, no per-device Xcode test infrastructure.
   *  - 'xcodebuild': `xcodebuild test-without-building` — heavier (~103 MB),
   *    fallback when go-ios fails.
   */
  LAUNCHER: (process.env.WDA_LAUNCHER ?? 'go-ios') as 'go-ios' | 'xcodebuild',

  /** WebDriverAgent fork for standalone launching (see packages/ios-agent). */
  WDA: {
    project: process.env.WDA_PROJECT ?? `${process.env.HOME}/WebDriverAgent/WebDriverAgent.xcodeproj`,
    scheme: process.env.WDA_SCHEME ?? 'WebDriverAgentRunner',
    team: process.env.WDA_TEAM ?? '',
    bundle: process.env.WDA_BUNDLE ?? 'com.mobiledevicefarm.wda',
    /** Runner bundle (installed on the phone) — for go-ios runwda. */
    testRunnerBundle: process.env.WDA_TESTRUNNER_BUNDLE ?? 'com.mobiledevicefarm.wda.xctrunner',
    xctestConfig: process.env.WDA_XCTEST_CONFIG ?? 'WebDriverAgentRunner.xctest',
  },

  /**
   * HOST ports per phone (via iproxy). Device-side always the same:
   * WDA 8100, FastInput 8300, MJPEG 9100 — we distinguish them on the host. By
   * default the provider assigns a fixed per-udid offset itself (file
   * ~/.mdf-ios-ports.json); these maps override it explicitly when a specific
   * port must be pinned.
   */
  FASTINPUT_PORTS: parsePorts(process.env.FASTINPUT_PORTS),
  MJPEG_PORTS: parsePorts(process.env.MJPEG_PORTS),
  WDA_PORTY: parsePorts(process.env.WDA_PORTS),

  /** Port base — the provider adds a persistent per-udid offset to it. */
  WDA_PORT_BASE: parseInt(process.env.WDA_PORT_BASE ?? '8100', 10),
  FASTINPUT_PORT_BASE: parseInt(process.env.FASTINPUT_PORT_BASE ?? '8300', 10),
  MJPEG_PORT_BASE: parseInt(process.env.MJPEG_PORT_BASE ?? '9100', 10),

  /**
   * Phone audio (VoiceOver on the laptop speakers — counterpart of Android's
   * TalkBack audio). A native helper (native/ios-audio-capture) pulls PCM via
   * CoreMediaIO, and the provider fans it out over WS. Kill-switch for when we
   * don't want audio (~192 kB/s bandwidth per listened phone).
   */
  AUDIO_ENABLED: process.env.IOS_AUDIO_ENABLED !== 'false',
  /**
   * Preview path. MJPEG (WDA screenshots, evenly paced) is the DEFAULT — smooth and
   * robust. The phone's own H.264 over USB (CoreMediaIO, like Vysor; ~14 fps → ~60
   * fps) is an opt-in via `IOS_VIDEO=1`: higher fps where it works, but on some
   * setups its frame pacing stutters visibly, so it isn't the default. Needs the
   * native helper (built by `pnpm build` on macOS); the front falls back to MJPEG
   * if it isn't producing frames.
   */
  VIDEO_ENABLED: process.env.IOS_VIDEO === '1',
  /**
   * One WS audio port for the whole iOS provider (udid in the
   * `/devices/:udid/audio` path), since one process serves all phones —
   * unlike Android (one port per phone). Outside 27905 (iOS API), 28003/28004+
   * (Android API/streams), 28100+ (remote debug).
   */
  AUDIO_WS_PORT: parseInt(process.env.IOS_AUDIO_WS_PORT ?? '27906', 10),
  /**
   * udid → CoreMediaIO uniqueID ("udid:uniqueID,..."). CMIO doesn't expose the UDID,
   * so with multiple phones you must map it manually; a single phone works without.
   */
  AUDIO_UNIQUE_IDS: parseUniqueIds(process.env.IOS_AUDIO_UNIQUE_IDS),

  /** Address at which browsers see the provider (remote access); locally = API_HOST. */
  EXTERNAL_HOST: process.env.EXTERNAL_HOST ?? process.env.IOS_API_HOST ?? '127.0.0.1',
  /** TLS for the WS audio (wss) — the same files as Android (see docs/en/https.md). */
  TLS_CERT: process.env.TLS_CERT ?? '',
  TLS_KEY: process.env.TLS_KEY ?? '',
};

export const API_BASE_URL = `http://${config.API_HOST}:${config.API_PORT}`;

/** Whether the WS audio goes over TLS (both files must be present). */
export const AUDIO_TLS = Boolean(config.TLS_CERT && config.TLS_KEY);

/**
 * Phone audio stream URL, published in the device state (like Android's
 * `streamUrl`). The browser opens it with a ticket: `?ticket=...`.
 */
/** The fast H.264 preview — same WS server and ticket as audio (src/video.ts). */
export function videoStreamUrlFor(udid: string): string {
  const scheme = AUDIO_TLS ? 'wss' : 'ws';
  return `${scheme}://${config.EXTERNAL_HOST}:${config.AUDIO_WS_PORT}/devices/${udid}/video`;
}

export function audioStreamUrlFor(udid: string): string {
  const scheme = AUDIO_TLS ? 'wss' : 'ws';
  return `${scheme}://${config.EXTERNAL_HOST}:${config.AUDIO_WS_PORT}/devices/${udid}/audio`;
}
