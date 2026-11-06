import type { DeviceTracker } from '../tracker.js';

/**
 * Execute ADB shell command on device and return output.
 */
export async function executeShell(
  tracker: DeviceTracker,
  serial: string,
  command: string
): Promise<string> {
  const client = tracker.getAdbClient();
  const device = client.getDevice(serial);
  const stream = await device.shell(command);

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    stream.on('error', reject);
  });
}
