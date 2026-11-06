import net from 'node:net';

/**
 * Thin input-channel client (Fast Input) — see packages/ios-agent.
 *
 * Persistent TCP socket to the on-phone agent (via iproxy/go-ios forward).
 * Coordinates in screen POINTS. Commands are fire-and-forget; the agent sends a
 * 1-byte ACK (0x06) after each — we swallow it, `info()` has its own read.
 */

const MSG_TYPE = { TAP: 0x01, SWIPE: 0x05, PRESS: 0x06, TEXT: 0x10, BUTTON: 0x20, INFO: 0x30 } as const;

function frame(type: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(3);
  header.writeUInt8(type, 0);
  header.writeUInt16BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function f32(...values: number[]): Buffer {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((w, i) => buf.writeFloatBE(w, i * 4));
  return buf;
}

export interface ScreenInfo {
  width: number;
  height: number;
  orientation: number;
}

export class ThinInputClient {
  #socket: net.Socket | null = null;
  #host: string;
  #port: number;

  constructor(opts: { host?: string; port: number }) {
    this.#host = opts.host ?? '127.0.0.1';
    this.#port = opts.port;
  }

  get connected(): boolean {
    return this.#socket !== null && !this.#socket.destroyed;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.#host, port: this.#port }, () => {
        s.setNoDelay(true);
        s.on('data', () => {}); // swallow ACKs (0x06)
        this.#socket = s;
        resolve();
      });
      s.on('error', reject);
      s.on('close', () => {
        if (this.#socket === s) this.#socket = null;
      });
    });
  }

  #send(buf: Buffer): void {
    if (!this.#socket) throw new Error('ThinInputClient: not connected');
    this.#socket.write(buf);
  }

  tap(x: number, y: number): void {
    this.#send(frame(MSG_TYPE.TAP, f32(x, y)));
  }
  swipe(x1: number, y1: number, x2: number, y2: number, durMs = 200): void {
    this.#send(frame(MSG_TYPE.SWIPE, f32(x1, y1, x2, y2, durMs)));
  }
  press(x: number, y: number, durMs = 600): void {
    this.#send(frame(MSG_TYPE.PRESS, f32(x, y, durMs)));
  }
  text(str: string): void {
    const utf8 = Buffer.from(str, 'utf8');
    const payload = Buffer.alloc(2 + utf8.length);
    payload.writeUInt16BE(utf8.length, 0);
    utf8.copy(payload, 2);
    this.#send(frame(MSG_TYPE.TEXT, payload));
  }
  /** button: 0 = home. */
  button(button: number): void {
    this.#send(frame(MSG_TYPE.BUTTON, Buffer.from([button])));
  }

  info(timeoutMs = 2000): Promise<ScreenInfo> {
    return new Promise((resolve, reject) => {
      const s = this.#socket;
      if (!s) return reject(new Error('not connected'));
      const onData = (data: Buffer) => {
        if (data.length >= 12 && data[0] === MSG_TYPE.INFO) {
          s.off('data', onData);
          resolve({
            width: data.readFloatBE(3),
            height: data.readFloatBE(7),
            orientation: data.readUInt8(11),
          });
        }
      };
      s.on('data', onData);
      this.#send(frame(MSG_TYPE.INFO));
      setTimeout(() => {
        s.off('data', onData);
        reject(new Error('info: timeout'));
      }, timeoutMs);
    });
  }

  close(): void {
    this.#socket?.end();
    this.#socket = null;
  }
}
