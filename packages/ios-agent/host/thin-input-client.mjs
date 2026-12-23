/**
 * Host-side client for the thin input channel (Fast Input).
 *
 * Connects to the on-phone agent over TCP — in the farm via `go-ios forward
 * <host_port> <phone_port>` (like `adb forward`). Sends the binary protocol from
 * `PROTOCOL.md`. This is the `WejscieBackend` implementation from the iOS support
 * project (notes/en/ios-support.md, §5): the iOS provider wires this in instead of
 * HTTP WDA for the hot path (tap/swipe/press).
 *
 * Coordinates are given in screen POINTS. Mapping from preview pixels is done by
 * the layer above (it knows the video dimensions from CoreMediaIO); points
 * arrive here already.
 *
 * Running the smoke test (after `go-ios forward 8300 8300`):
 *   node thin-input-client.mjs tap 100 200
 *   node thin-input-client.mjs swipe 100 600 100 200 300
 *   node thin-input-client.mjs info
 */

import net from 'node:net';

const MSG_TYPE = {
  TAP: 0x01,
  DOWN: 0x02,
  MOVE: 0x03,
  UP: 0x04,
  SWIPE: 0x05,
  PRESS: 0x06,
  TEXT: 0x10,
  BUTTON: 0x20,
  INFO: 0x30,
};

/** Builds a frame [type:u8][len:u16 BE][payload]. */
function frame(type, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(3);
  header.writeUInt8(type, 0);
  header.writeUInt16BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function f32(...values) {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((w, i) => buf.writeFloatBE(w, i * 4));
  return buf;
}

/**
 * Client holding one persistent connection to the agent.
 *
 * `WejscieBackend`: tap/swipe/press/text/button + info. Input commands are
 * fire-and-forget (no ACK) — latency is the priority.
 */
export class ThinInputClient {
  #socket = null;
  #host;
  #port;

  constructor({ host = '127.0.0.1', port = 8300 } = {}) {
    this.#host = host;
    this.#port = port;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.#host, port: this.#port }, () => {
        s.setNoDelay(true); // hot path, no Nagle buffering
        // The server returns a 1-byte ACK (0x06) after each input command. With
        // fire-and-forget we don't care — we drain it so the buffer doesn't grow.
        // `info()` adds its own listener and will see its own frame anyway.
        s.on('data', () => {});
        this.#socket = s;
        resolve();
      });
      s.on('error', reject);
      s.on('close', () => {
        if (this.#socket === s) this.#socket = null;
      });
    });
  }

  #send(buf) {
    if (!this.#socket) throw new Error('ThinInputClient: not connected (call connect())');
    this.#socket.write(buf);
  }

  tap(x, y) {
    this.#send(frame(MSG_TYPE.TAP, f32(x, y)));
  }

  swipe(x1, y1, x2, y2, durMs = 200) {
    this.#send(frame(MSG_TYPE.SWIPE, f32(x1, y1, x2, y2, durMs)));
  }

  press(x, y, durMs = 600) {
    this.#send(frame(MSG_TYPE.PRESS, f32(x, y, durMs)));
  }

  text(str) {
    const utf8 = Buffer.from(str, 'utf8');
    const payload = Buffer.alloc(2 + utf8.length);
    payload.writeUInt16BE(utf8.length, 0);
    utf8.copy(payload, 2);
    this.#send(frame(MSG_TYPE.TEXT, payload));
  }

  /** button: 0 = home. */
  button(button) {
    this.#send(frame(MSG_TYPE.BUTTON, Buffer.from([button])));
  }

  /** Asks the agent for screen size and orientation. */
  info() {
    return new Promise((resolve, reject) => {
      if (!this.#socket) return reject(new Error('not connected'));
      const onData = (data) => {
        // Response: [type=0x30][len=9][f32 w][f32 h][u8 orient]
        if (data.length >= 12 && data[0] === MSG_TYPE.INFO) {
          this.#socket.off('data', onData);
          resolve({
            width: data.readFloatBE(3),
            height: data.readFloatBE(7),
            orientation: data.readUInt8(11),
          });
        }
      };
      this.#socket.on('data', onData);
      this.#send(frame(MSG_TYPE.INFO));
      setTimeout(() => {
        this.#socket?.off('data', onData);
        reject(new Error('info: no response (timeout)'));
      }, 2000);
    });
  }

  close() {
    this.#socket?.end();
    this.#socket = null;
  }
}

// --- Command-line smoke test ---
if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2);
  const KNOWN = ['tap', 'swipe', 'press', 'text', 'button', 'info'];
  const USAGE = 'usage: tap x y | swipe x1 y1 x2 y2 [ms] | press x y [ms] | text ... | button [n] | info';

  // Help/unknown command: we don't connect (without a phone it would throw anyway).
  if (!KNOWN.includes(cmd)) {
    console.log(USAGE);
    process.exit(cmd ? 1 : 0);
  }

  const client = new ThinInputClient({
    host: process.env.FASTINPUT_HOST ?? '127.0.0.1',
    port: Number(process.env.FASTINPUT_PORT ?? 8300),
  });

  const numbers = args.map(Number);
  try {
    await client.connect();
    switch (cmd) {
      case 'tap': client.tap(numbers[0], numbers[1]); break;
      case 'swipe': client.swipe(numbers[0], numbers[1], numbers[2], numbers[3], numbers[4] ?? 200); break;
      case 'press': client.press(numbers[0], numbers[1], numbers[2] ?? 600); break;
      case 'text': client.text(args.join(' ')); break;
      case 'button': client.button(numbers[0] ?? 0); break;
      case 'info': console.log(await client.info()); break;
    }
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
  } finally {
    // Give the fire-and-forget command a moment to go out before we close the socket.
    setTimeout(() => client.close(), 100);
  }
}
