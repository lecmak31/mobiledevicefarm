import { describe, it, expect } from 'vitest';
import {
  ScrcpyStreamParser,
  PACKET_CONFIG,
  PACKET_KEYFRAME,
  PACKET_DELTA,
} from '../src/android/scrcpy-stream-parser.js';

/**
 * scrcpy 4.x stream framing.
 *
 * Bytes are built the way they appear in the SM-A346B dump: the high bit
 * decides whether we read a session packet or a data packet. In 3.x there were
 * no session packets, and the flags sat one bit higher — a mistake here yields
 * a stream that looks corrupt even though everything arrives.
 */
describe('Parser strumienia scrcpy', () => {
  const session = (w: number, h: number) => {
    const b = Buffer.alloc(12);
    b.writeUInt32BE(0x80000000, 0);
    b.writeUInt32BE(w, 4);
    b.writeUInt32BE(h, 8);
    return b;
  };

  const pkg = (flags: bigint, data: Buffer) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeBigUInt64BE(flags, 0);
    b.writeUInt32BE(data.length, 8);
    data.copy(b, 12);
    return b;
  };

  const CONFIG = 0x4000000000000000n;
  const KEYFRAME = 0x2000000000000000n;

  function collect(parser: ScrcpyStreamParser) {
    const packageNames: any[] = [];
    const sessions: any[] = [];
    parser.on('packet', (p) => packageNames.push(p));
    parser.on('session', (s) => sessions.push(s));
    return { packageNames, sessions };
  }

  it('czyta pakiet sesji z rozmiarem obrazu', () => {
    const parser = new ScrcpyStreamParser();
    const { sessions } = collect(parser);
    parser.push(session(368, 800));
    expect(sessions).toEqual([{ width: 368, height: 800 }]);
  });

  it('rozpoznaje pakiet konfiguracyjny i klatkę kluczową', () => {
    const parser = new ScrcpyStreamParser();
    const { packageNames } = collect(parser);
    parser.push(pkg(CONFIG, Buffer.from([1, 2, 3])));
    parser.push(pkg(KEYFRAME | 5000n, Buffer.from([4, 5])));
    parser.push(pkg(6000n, Buffer.from([6])));

    expect(packageNames.map((p) => p.type)).toEqual([PACKET_CONFIG, PACKET_KEYFRAME, PACKET_DELTA]);
    expect(packageNames[1].pts).toBe(5000n);
    expect(packageNames[2].pts).toBe(6000n);
  });

  it('nie myli pakietu sesji z klatką o wysokim PTS', () => {
    // PTS takes 61 bits, so a large value can't set the session bit.
    const parser = new ScrcpyStreamParser();
    const { packageNames, sessions } = collect(parser);
    parser.push(pkg(0x1FFFFFFFFFFFFFFFn, Buffer.from([9])));
    expect(sessions).toHaveLength(0);
    expect(packageNames).toHaveLength(1);
    expect(packageNames[0].pts).toBe(0x1FFFFFFFFFFFFFFFn);
  });

  it('czyta sesję pojawiającą się w środku strumienia', () => {
    // This is what a screen rotation looks like: data, new size, more data.
    const parser = new ScrcpyStreamParser();
    const { packageNames, sessions } = collect(parser);
    parser.push(Buffer.concat([
      pkg(1000n, Buffer.from([1])),
      session(800, 368),
      pkg(CONFIG, Buffer.from([2, 3])),
    ]));

    expect(sessions).toEqual([{ width: 800, height: 368 }]);
    expect(packageNames.map((p) => p.type)).toEqual([PACKET_DELTA, PACKET_CONFIG]);
  });

  it('składa pakiet nadchodzący w kawałkach', () => {
    // TCP splits data wherever it likes; the parser must wait for the rest.
    const parser = new ScrcpyStreamParser();
    const { packageNames } = collect(parser);
    const whole = pkg(KEYFRAME, Buffer.from([7, 7, 7, 7, 7]));

    parser.push(whole.subarray(0, 5));
    expect(packageNames).toHaveLength(0);
    parser.push(whole.subarray(5, 14));
    expect(packageNames).toHaveLength(0);
    parser.push(whole.subarray(14));

    expect(packageNames).toHaveLength(1);
    expect(packageNames[0].data).toEqual(Buffer.from([7, 7, 7, 7, 7]));
  });

  it('czeka na całą sesję rozbitą na dwa kawałki', () => {
    const parser = new ScrcpyStreamParser();
    const { sessions } = collect(parser);
    const s = session(368, 800);
    parser.push(s.subarray(0, 7));
    expect(sessions).toHaveLength(0);
    parser.push(s.subarray(7));
    expect(sessions).toEqual([{ width: 368, height: 800 }]);
  });
});
