import { hostname } from 'node:os';
import { loadEnv } from '@mdf/shared/load-env';
loadEnv(import.meta.url);

export const config = {
  ADB_HOST: process.env.ADB_HOST ?? '127.0.0.1',
  ADB_PORT: parseInt(process.env.ADB_PORT ?? '5037', 10),
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  /**
   * Identity of the provider, i.e. the machine with the phones.
   *
   * It used to derive from the process PID, so every restart created a new
   * provider: the farm couldn't tie a machine to its earlier life, and
   * warnings grouped by provider (silence, version mismatch) referred to an
   * entity that vanished the first time the service came back up.
   *
   * The hostname is stable per machine and differs between machines — exactly
   * what "provider" is supposed to mean. Overridable when two should run on
   * one host.
   */
  PROVIDER_ID: process.env.PROVIDER_ID ?? `provider-${hostname()}`,
  // Port of the provider's own API; the server calls it for device operations.
  PROVIDER_API_PORT: parseInt(process.env.PROVIDER_API_PORT ?? '28003', 10),
  // Screen streams: one port per device, counting up from this value.
  WS_BASE_PORT: parseInt(process.env.WS_BASE_PORT ?? '28004', 10),
  /**
   * Public address prefix for the stream when the farm sits behind a TLS proxy —
   * e.g. `wss://farm.company.com/stream`. The provider appends the phone's port
   * number, which the proxy uses to route the connection. Empty means "no proxy":
   * the address is then built directly to the provider.
   */
  EXTERNAL_STREAM_BASE: process.env.EXTERNAL_STREAM_BASE?.trim() ?? '',
  /**
   * TLS cert and key — the same as the server's. When present, video streams
   * run over `wss://`, because a page served over https is not allowed to open
   * `ws://`. Issued by `ops/cert.sh`, see docs/en/https.md.
   */
  TLS_CERT: process.env.TLS_CERT?.trim() ?? '',
  TLS_KEY: process.env.TLS_KEY?.trim() ?? '',
  API_URL: process.env.API_URL ?? 'http://localhost:28001',
  // Also one port per device (adb connect). The gap from the streams is
  // deliberate: at ~96 devices per provider the ranges still won't overlap.
  // Device audio. A kill switch in case of a phone that chokes on it —
  // costs ~16 KB/s while audio plays, a fraction of the video.
  AUDIO_ENABLED: process.env.SCRCPY_AUDIO !== 'false',
  REMOTE_DEBUG_PORT_BASE: parseInt(process.env.REMOTE_DEBUG_PORT_BASE ?? '28100', 10),
  /**
   * Hard limit on holding a phone via an OPEN remote-ADB connection. An open
   * bridge counts as work (a debug session paused on a breakpoint can be quiet),
   * but a forgotten `adb connect` must not bind a phone forever. 8 h.
   */
  REMOTE_DEBUG_MAX_HOLD_MS: parseInt(process.env.REMOTE_DEBUG_MAX_HOLD_MS ?? String(8 * 60 * 60 * 1000), 10),
};
