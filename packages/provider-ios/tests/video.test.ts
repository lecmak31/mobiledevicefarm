import { describe, it, expect } from 'vitest';
import { FrameParser, FRAME_CONFIG, FRAME_KEY, FRAME_DELTA, respawnDelay } from '../src/video.js';
import { staleTunnelPorts } from '../src/tunnel-health.js';

function frame(type: number, pts: number, payload: Buffer): Buffer {
  const h = Buffer.alloc(13);
  h.writeUInt8(type, 0);
  h.writeUInt32BE(payload.length, 1);
  h.writeBigUInt64BE(BigInt(pts), 5);
  return Buffer.concat([h, payload]);
}

describe('Strumień H.264 z pomocnika', () => {
  it('składa ramki rozcięte w dowolnym miejscu między porcjami stdout', () => {
    const got: [number, number, string][] = [];
    const p = new FrameParser((t, pts, data) => got.push([t, pts, data.toString()]));
    const all = Buffer.concat([
      frame(FRAME_CONFIG, 0, Buffer.from('{"codec":"avc1.640033"}')),
      frame(FRAME_KEY, 1000, Buffer.from('KEY')),
      frame(FRAME_DELTA, 17000, Buffer.from('D')),
    ]);
    for (let i = 0; i < all.length; i += 5) p.push(all.subarray(i, i + 5));
    expect(got).toEqual([[1, 0, '{"codec":"avc1.640033"}'], [2, 1000, 'KEY'], [3, 17000, 'D']]);
  });
});

describe('Restart pomocnika', () => {
  it('bez klatek przerwa rośnie do 5 min, żeby nie przepinać USB co chwilę', () => {
    expect([0, 1, 2, 3].map(respawnDelay)).toEqual([3000, 6000, 12000, 24000]);
    expect(respawnDelay(20)).toBe(300_000);
  });
});

describe('Tunel go-ios po przepięciu USB', () => {
  const answer = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch;

  it('wskazuje port zgłoszony przez agenta, na którym nic nie nasłuchuje', async () => {
    const listening = new Set([60106]);
    const stale = await staleTunnelPorts(async (p) => listening.has(p),
      answer([{ udid: 'A', userspaceTunPort: 60106 }, { udid: 'B', userspaceTunPort: 60570 }]));
    expect(stale).toEqual([60570]);
  });

  it('zdrowy albo pusty tunel to brak alarmu', async () => {
    expect(await staleTunnelPorts(async () => true, answer([{ userspaceTunPort: 60106 }]))).toEqual([]);
    expect(await staleTunnelPorts(async () => false, answer([]))).toEqual([]);
    expect(await staleTunnelPorts(async () => false, answer({ nope: 1 }))).toEqual([]);
  });
});
