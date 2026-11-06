import { EventEmitter } from 'node:events';

// Packet type constants (shared with browser)
export const PACKET_CONFIG = 0;
export const PACKET_KEYFRAME = 1;
export const PACKET_DELTA = 2;
export const PACKET_AUDIO = 3;

// Binary message header: [type: u8][pts: u64be][h264_data: bytes]
export const WS_HEADER_SIZE = 9;

export interface ScrcpyPacket {
  type: number; // PACKET_CONFIG | PACKET_KEYFRAME | PACKET_DELTA
  pts: bigint;
  data: Buffer;
}

/** New image size; scrcpy 4.x sends it on every session change. */
export interface ScrcpySession {
  width: number;
  height: number;
}

/**
 * Assembles the raw scrcpy TCP stream into whole packets.
 *
 * scrcpy 4.x format — confirmed from a byte dump of an SM-A346B:
 *
 * The high bit of the first word decides what we read next:
 *
 *   1 → session packet (12 B): flags (4) + width (4) + height (4).
 *       Arrives at the start and on every capture-session change,
 *       i.e. including screen rotation.
 *   0 → data packet: pts_flags (8 B) + size (4 B) + data.
 *       Bit 62: config packet (SPS/PPS)
 *       Bit 61: key frame (IDR)
 *       Bits 0-60: PTS in microseconds
 *
 * scrcpy 3.x had no session packets, and the flags sat one bit higher: config
 * at 63, key frame at 62. The image size then came once, in the socket header,
 * and an orientation change had no way to get through it.
 *
 * Emits 'packet' (ScrcpyPacket) and 'session' (ScrcpySession).
 */
export class ScrcpyStreamParser extends EventEmitter {
  private buffer = Buffer.alloc(0);

  /**
   * Feed raw TCP data from scrcpy video socket.
   */
  push(chunk: Buffer): void {
    // Append to buffer
    this.buffer = Buffer.concat([this.buffer, chunk]);

    // Extract as many complete packets as possible
    while (this.buffer.length >= 12) {
      // A session packet is identified by the high bit — it is a fixed 12 bytes
      // and carries no image data.
      if ((this.buffer.readUInt32BE(0) & 0x80000000) !== 0) {
        const width = this.buffer.readUInt32BE(4);
        const height = this.buffer.readUInt32BE(8);
        this.buffer = this.buffer.subarray(12);
        this.emit('session', { width, height } satisfies ScrcpySession);
        continue;
      }

      // Read pts_flags (8 bytes) and packet_size (4 bytes)
      const ptsFlags = this.buffer.readBigUInt64BE(0);
      const packetSize = this.buffer.readUInt32BE(8);

      // Check if we have the full packet
      if (this.buffer.length < 12 + packetSize) {
        break; // Wait for more data
      }

      // Extract H.264 payload
      const h264Data = this.buffer.subarray(12, 12 + packetSize);

      // Advance buffer
      this.buffer = this.buffer.subarray(12 + packetSize);

      // Determine packet type from flags
      const isConfig = (ptsFlags & 0x4000000000000000n) !== 0n;
      const isKeyframe = (ptsFlags & 0x2000000000000000n) !== 0n;

      // Extract PTS (lower 61 bits)
      const pts = ptsFlags & 0x1FFFFFFFFFFFFFFFn;

      let type: number;
      if (isConfig) {
        type = PACKET_CONFIG;
      } else if (isKeyframe) {
        type = PACKET_KEYFRAME;
      } else {
        type = PACKET_DELTA;
      }

      this.emit('packet', {
        type,
        pts,
        data: Buffer.from(h264Data), // Copy so it's not affected by buffer reuse
      } satisfies ScrcpyPacket);
    }
  }

  /**
   * Build a binary WebSocket message with our header format.
   * [type: u8][pts: u64be][h264_data: bytes]
   */
  static buildWsMessage(packet: ScrcpyPacket): Buffer {
    const msg = Buffer.alloc(WS_HEADER_SIZE + packet.data.length);
    msg.writeUInt8(packet.type, 0);
    msg.writeBigUInt64BE(packet.pts, 1);
    packet.data.copy(msg, WS_HEADER_SIZE);
    return msg;
  }
}
