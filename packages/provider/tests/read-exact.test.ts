import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { __testing } from '../src/android/scrcpy.js';

const { readExact } = __testing;

/**
 * Reading scrcpy header frames.
 *
 * A regression test for a bug caught by neither typecheck, lint, nor any test —
 * it only surfaced on a plugged-in phone. scrcpy sends the control byte and the
 * 64-byte device name in ONE TCP segment. The previous implementation attached
 * a 'data' listener for a single read and detached it right after, leaving the
 * socket in flowing mode; the 64 bytes arriving with the first byte were lost.
 * The name and image dimensions were read at an offset and came out as garbage
 * (width 1703444480 instead of 368).
 *
 * The tests reproduce that layout: everything in one write, then reads in
 * pieces.
 */
describe('readExact — odczyt ramek nagłówka', () => {
  const cleanup: (() => void)[] = [];

  afterEach(() => {
    cleanup.splice(0).forEach((fn) => fn());
  });

  /** A pair of TCP sockets: returns the reading side and a writing function. */
  async function socketPair(): Promise<{
    read: net.Socket;
    write: (buf: Buffer) => void;
    end: () => void;
  }> {
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as net.AddressInfo;

    const [read, serverSide] = await Promise.all([
      new Promise<net.Socket>((r) => {
        const s = net.connect(port, '127.0.0.1', () => r(s));
      }),
      new Promise<net.Socket>((r) => server.once('connection', r)),
    ]);

    cleanup.push(() => {
      read.destroy();
      serverSide.destroy();
      server.close();
    });

    return {
      read,
      write: (buf) => serverSide.write(buf),
      end: () => serverSide.end(),
    };
  }

  it('nie gubi bajtów, gdy nagłówek przyjdzie jednym segmentem', async () => {
    const { read, write } = await socketPair();

    // Exact layout from the device: 0x00 | "SM-A346B" + zeros up to 64 | "h264" | w | h
    const header = Buffer.alloc(1 + 64 + 12);
    header.writeUInt8(0, 0);
    header.write('SM-A346B', 1, 'ascii');
    header.write('h264', 65, 'ascii');
    header.writeUInt32BE(368, 69);
    header.writeUInt32BE(800, 73);
    write(header);

    const dummy = await readExact(read, 1);
    const nameBuf = await readExact(read, 64);
    const codec = await readExact(read, 12);

    expect(dummy[0]).toBe(0);
    expect(nameBuf.toString('utf-8').replace(/\0/g, '').trim()).toBe('SM-A346B');
    expect(codec.subarray(0, 4).toString('ascii')).toBe('h264');
    expect(codec.readUInt32BE(4)).toBe(368);
    expect(codec.readUInt32BE(8)).toBe(800);
  });

  it('zostawia nadmiarowe bajty dla kolejnego konsumenta', async () => {
    // The video stream follows the header immediately — it must reach, in full,
    // the consumer that attaches later.
    const { read, write } = await socketPair();
    write(Buffer.concat([Buffer.from([1, 2, 3]), Buffer.from('RESZTA-STRUMIENIA')]));

    expect([...(await readExact(read, 3))]).toEqual([1, 2, 3]);

    const rest = await new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      read.on('data', (c: Buffer) => {
        chunks.push(c);
        if (Buffer.concat(chunks).length >= 17) resolve(Buffer.concat(chunks));
      });
      read.resume();
    });
    expect(rest.toString()).toBe('RESZTA-STRUMIENIA');
  });

  it('składa odczyt z wielu segmentów', async () => {
    const { read, write } = await socketPair();

    const promise = readExact(read, 10);
    write(Buffer.from([1, 2, 3]));
    await new Promise((r) => setTimeout(r, 20));
    write(Buffer.from([4, 5, 6, 7]));
    await new Promise((r) => setTimeout(r, 20));
    write(Buffer.from([8, 9, 10]));

    expect([...(await promise)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('zgłasza błąd, gdy gniazdo zamknie się w trakcie', async () => {
    const { read, write, end } = await socketPair();
    const promise = readExact(read, 100);
    write(Buffer.from([1, 2, 3]));
    end();

    await expect(promise).rejects.toThrow(/closed/);
  });

  it('zgłasza błąd po przekroczeniu czasu', async () => {
    const { read, write } = await socketPair();
    const promise = readExact(read, 100, 150);
    write(Buffer.from([1, 2, 3]));

    await expect(promise).rejects.toThrow(/timed out/i);
  });
});
