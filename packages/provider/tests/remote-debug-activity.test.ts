import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import {
  startRemoteDebug,
  stopRemoteDebug,
  consumeBridgeActivity,
} from '../src/android/remote-debug.js';

/**
 * ADB-bridge traffic as a trace of work.
 *
 * Debugging over `adb` is completely silent from the server's point of view:
 * the person works in a console, the farm sees not one request, and after the
 * idle limit it takes the phone away mid-work. STF extends the lease on every
 * bit of traffic on the connection (`conn.on('userActivity')` in `connect.js`) —
 * same here, only the signal rides to the server in the heartbeat.
 */

/**
 * A valid Android RSAPublicKey structure — the same one ~/.android/adbkey.pub
 * contains. The parser checks the byte layout, so a structure with the right
 * sizes is enough; nothing is signed with it.
 *
 * Layout: len(4) | n0inv(4) | n[len] | rr[len] | exponent(4)
 */
function adbKey(comment = 'test@host'): string {
  const words = 64; // 2048 bits
  const len = words * 4;
  const struct = Buffer.alloc(4 + 4 + len + len + 4);
  struct.writeUInt32LE(words, 0);
  struct.writeUInt32LE(0xdeadbeef, 4);
  for (let i = 0; i < len; i++) {
    struct[8 + i] = (1 + i) % 256;
    struct[8 + len + i] = (1 + i * 7) % 256;
  }
  struct.writeUInt32LE(65537, 8 + len + len);
  return `${struct.toString('base64')} ${comment}`;
}

/** Bridge stub: a TCP server that talks to no phone. */
function adbStub() {
  return {
    createTcpUsbBridge: () => net.createServer(),
  };
}

describe('Aktywność mostu ADB', () => {
  afterEach(async () => {
    await stopRemoteDebug('SERIAL-MOST');
    consumeBridgeActivity('SERIAL-MOST');
  });

  it('bez połączenia nie zgłasza aktywności', async () => {
    await startRemoteDebug(adbStub(), 'SERIAL-MOST', [adbKey()]);

    expect(consumeBridgeActivity('SERIAL-MOST')).toBe(false);
  });

  it('otwarte połączenie liczy się jako praca — powtarzalnie (breakpoint = cisza)', async () => {
    const { port } = await startRemoteDebug(adbStub(), 'SERIAL-MOST', [adbKey()]);

    const client = net.createConnection({ host: '127.0.0.1', port });
    await new Promise<void>((resolve, reject) => {
      client.on('connect', () => resolve());
      client.on('error', reject);
    });
    // The server needs time to handle the connection event.
    await new Promise((r) => setTimeout(r, 50));

    // The key change: an open connection is activity even WITHOUT packets and on
    // repeated reads — otherwise a debug session at a breakpoint would be killed.
    expect(consumeBridgeActivity('SERIAL-MOST')).toBe(true);
    expect(consumeBridgeActivity('SERIAL-MOST')).toBe(true);

    // After the connection closes — no open bridge, no activity.
    client.destroy();
    await new Promise((r) => setTimeout(r, 50));
    expect(consumeBridgeActivity('SERIAL-MOST')).toBe(false);
  });
});
