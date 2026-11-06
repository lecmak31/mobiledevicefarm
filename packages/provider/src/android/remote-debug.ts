import net from 'node:net';
import pino from 'pino';
import { config } from '../config.js';
import { externalAddress } from '../addresses.js';
import { parseAdbPublicKey } from '@mdf/shared/adb-key';

const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
});

interface DebugSession {
  serial: string;
  port: number;
  server: net.Server;
  /** RSA moduli of the keys allowed for this session, in hex. */
  allowedModules: Set<string>;
  /** How many bridge connections are open — open = activity (see consumeBridgeActivity). */
  connections: number;
  /** When the bridge came up — hard limit on holding a forgotten `adb connect`. */
  openedAt: number;
  /** Diagnostics for /status (tell a firewall from a bad key during support). */
  lastConnectionAt?: number;
  lastRemote?: string;
}

const activeSessions = new Map<string, DebugSession>();

/**
 * Trace of REAL ADB traffic since the last read.
 *
 * Debugging over `adb`/an IDE can be long and quiet: at a breakpoint not one
 * packet flows. So activity is both real traffic (adbkit's `userActivity` event
 * — NOT `data`, which the bridge Socket doesn't emit) and the mere fact of an
 * OPEN bridge connection, with a hard limit (`REMOTE_DEBUG_MAX_HOLD_MS`) on a
 * forgotten `adb connect`.
 */
const bridgeActivity = new Set<string>();

/** "Was there activity?" for the heartbeat: real ADB traffic or an open connection within the limit. */
export function consumeBridgeActivity(serial: string): boolean {
  const hadActivity = bridgeActivity.delete(serial);
  if (hadActivity) return true;
  const s = activeSessions.get(serial);
  return !!s && s.connections > 0 && Date.now() - s.openedAt < config.REMOTE_DEBUG_MAX_HOLD_MS;
}

// Port pool WITH REUSE. Previously `nextPort++` never returned a port, so after
// many enable/detach cycles the number grew endlessly into other ranges.
const usedPorts = new Set<number>();
function allocPort(): number {
  let p = config.REMOTE_DEBUG_PORT_BASE;
  while (usedPorts.has(p)) p++;
  usedPorts.add(p);
  return p;
}
function freePort(p: number): void { usedPorts.delete(p); }

export class NoAuthorizedKeysError extends Error {
  constructor() {
    super('No authorized ADB keys — cannot open the bridge');
    this.name = 'NoAuthorizedKeysError';
  }
}

/**
 * The key's RSA modulus, or null when the key can't be parsed.
 *
 * Parsing lives in @mdf/shared so the server (which accepts keys and computes
 * fingerprints) and the provider (which enforces them) can't drift apart. We
 * compare moduli, not fingerprints: a fingerprint is MD5 — fine for showing a
 * key in the UI, not for deciding access.
 */
function modulusOf(base64Key: string): string | null {
  try {
    return parseAdbPublicKey(base64Key).modulus;
  } catch {
    return null;
  }
}

/**
 * Opens a TCP↔USB bridge that makes a cable-attached device reachable via
 * `adb connect` from another machine.
 *
 * The bridge admits only the keys listed in `allowedKeys` (the contents of
 * adbkey.pub files). An empty list is an error, not an open mode — a bridge with
 * no key control gives a shell on the phone to anyone who can reach the port.
 */
export async function startRemoteDebug(
  adbClient: any,
  serial: string,
  allowedKeys: string[]
): Promise<{ host: string; port: number; connectCommand: string }> {
  const allowedModules = new Set(
    allowedKeys.map(modulusOf).filter((m): m is string => m !== null)
  );

  if (allowedModules.size === 0) {
    throw new NoAuthorizedKeysError();
  }

  const host = externalAddress();

  // The bridge is already running — we refresh the key list, since the user may
  // have added a new key while the session was live.
  const existing = activeSessions.get(serial);
  if (existing) {
    // We ADD keys, we don't replace them: an admin enabling the bridge on
    // someone else's phone can't evict the session owner's keys (and key refresh
    // still works).
    for (const m of allowedModules) existing.allowedModules.add(m);
    return {
      host,
      port: existing.port,
      connectCommand: `adb connect ${host}:${existing.port}`,
    };
  }

  const port = allocPort();

  // The set is kept on the session and read only at authorization time, so the
  // key refresh above also applies to later connections.
  const session: DebugSession = {
    serial,
    port,
    server: null as unknown as net.Server,
    allowedModules,
    connections: 0,
    openedAt: Date.now(),
  };

  const server: net.Server = adbClient.createTcpUsbBridge(serial, {
    auth: (key: {
      n: { toString(radix: number): string };
      fingerprint?: string;
    }) => {
      const presented = key.n.toString(16).replace(/^0+/, '');
      if (session.allowedModules.has(presented)) {
        logger.info(
          { serial, fingerprint: key.fingerprint },
          'Remote ADB: key accepted'
        );
        return Promise.resolve();
      }
      logger.warn(
        { serial, fingerprint: key.fingerprint },
        'Remote ADB: key rejected — not on the allowed list'
      );
      return Promise.reject(new Error('ADB key is not authorized'));
    },
  });

  session.server = server;

  await new Promise<void>((resolve, reject) => {
    server.on('listening', () => resolve());
    // Listen failed (e.g. port in use) — free the reserved number, don't leak it.
    server.on('error', (err: Error) => { freePort(port); reject(err); });
    server.listen(port);
  });

  server.on('connection', (conn: net.Socket) => {
    // `conn` is an adbkit Socket (not a bare net.Socket): it emits `userActivity`
    // per packet, NOT `data`. We count an open connection as activity (breakpoint = silence).
    session.connections++;
    session.lastConnectionAt = Date.now();
    session.lastRemote = conn.remoteAddress ?? undefined;
    bridgeActivity.add(serial);
    logger.info({ serial, remote: conn.remoteAddress }, 'Remote ADB connection established');
    // A firewall/NAT can drop an idle connection during a long breakpoint pause.
    try { ((conn as unknown as { socket?: net.Socket }).socket)?.setKeepAlive(true, 30_000); } catch { /* best-effort */ }
    conn.on('userActivity', () => bridgeActivity.add(serial));
    let closed = false;
    const onClose = () => { if (closed) return; closed = true; session.connections = Math.max(0, session.connections - 1); };
    conn.on('end', onClose);
    conn.on('error', onClose);
    conn.on('close', onClose);
  });

  activeSessions.set(serial, session);
  logger.info(
    { serial, port, allowedKeys: allowedModules.size },
    'Remote debug started'
  );

  return {
    host,
    port,
    connectCommand: `adb connect ${host}:${port}`,
  };
}

/**
 * Stop remote debug for a device.
 */
export async function stopRemoteDebug(serial: string): Promise<void> {
  const session = activeSessions.get(serial);
  if (!session) return;
  // Remove it right away — we close the bridge synchronously, without waiting for
  // a callback that adbkit's `Server.close()` never fires (hence the earlier
  // permanent hang: releasing the phone waited ~5 min and the port stayed in use).
  activeSessions.delete(serial);
  freePort(session.port);
  try {
    const srv = session.server as unknown as { end?: () => void; close?: () => void };
    srv.end?.();   // adbkit: closes live connections
    srv.close?.(); // stops listening
  } catch (err) {
    logger.warn({ err, serial }, 'Remote debug: error closing the bridge');
  }
  logger.info({ serial }, 'Remote debug stopped');
}

/**
 * Get remote debug status for a device.
 */
export function getRemoteDebugStatus(serial: string): {
  enabled: boolean;
  host?: string;
  port?: number;
  connectCommand?: string;
  authorizedKeys?: number;
  connections?: number;
  lastConnectionAt?: number;
  lastRemote?: string;
} {
  const session = activeSessions.get(serial);
  if (!session) {
    return { enabled: false };
  }

  const host = externalAddress();
  return {
    enabled: true,
    host,
    port: session.port,
    connectCommand: `adb connect ${host}:${session.port}`,
    authorizedKeys: session.allowedModules.size,
    // Support diagnostics: how many connected and when/from where last — tells
    // "firewall blocks" (0 connections despite attempts) from "bad key" (rejections in the log).
    connections: session.connections,
    lastConnectionAt: session.lastConnectionAt,
    lastRemote: session.lastRemote,
  };
}

/**
 * Clean up all active debug sessions (for shutdown).
 */
export async function cleanupAllRemoteDebug(): Promise<void> {
  for (const [serial] of activeSessions) {
    await stopRemoteDebug(serial);
  }
}

/** Exported for tests — lets parsing be checked without a device. */
export const __testing = { modulusOf };
