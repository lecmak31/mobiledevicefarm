import { EventEmitter } from 'node:events';
import type { DeviceTracker } from '../tracker.js';

/**
 * Streams logcat from device.
 * Emits 'line' events with parsed logcat entries.
 */
export class LogcatStream extends EventEmitter {
  private stream: any = null;
  private tracker: DeviceTracker;
  private serial: string;

  constructor(tracker: DeviceTracker, serial: string) {
    super();
    this.tracker = tracker;
    this.serial = serial;
  }

  async start(filter?: string): Promise<void> {
    const client = this.tracker.getAdbClient();
    const device = client.getDevice(this.serial);

    // Clear logcat first, then stream
    const args = filter
      ? ['logcat', '-v', 'time', filter]
      : ['logcat', '-v', 'time'];

    this.stream = await device.shell(args.join(' '));

    let buffer = '';
    this.stream.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf-8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (line.trim()) {
          this.emit('line', line);
        }
      }
    });

    this.stream.on('end', () => {
      this.emit('end');
    });

    this.stream.on('error', (err: Error) => {
      this.emit('error', err);
    });
  }

  stop(): void {
    if (this.stream) {
      this.stream.destroy?.();
      this.stream = null;
    }
  }
}

/**
 * Get recent logcat lines (snapshot, not streaming).
 */
export async function getLogcatSnapshot(
  tracker: DeviceTracker,
  serial: string,
  lines: number = 100
): Promise<string[]> {
  const client = tracker.getAdbClient();
  const device = client.getDevice(serial);
  const stream = await device.shell(`logcat -v time -t ${lines}`);

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      const output = Buffer.concat(chunks).toString('utf-8');
      resolve(output.split('\n').filter((l: string) => l.trim()));
    });
    stream.on('error', reject);
  });
}
