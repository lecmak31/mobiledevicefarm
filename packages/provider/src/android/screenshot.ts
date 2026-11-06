import { execFile } from 'node:child_process';

/**
 * Take a screenshot via adb exec-out screencap -p.
 * exec-out gives raw binary without \r\n corruption.
 */
export async function takeScreenshot(serial: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      'adb',
      ['-s', serial, 'exec-out', 'screencap', '-p'],
      { encoding: 'buffer', maxBuffer: 20 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(stdout as unknown as Buffer);
      }
    );
  });
}

/**
 * Reboot device.
 */
export async function rebootDevice(serial: string, mode?: string): Promise<void> {
  // Only known modes reach `adb reboot [mode]`; args are passed as an array
  // (not through the shell), and we still validate the value so nothing foreign gets in.
  const args = ['-s', serial, 'reboot'];
  if (mode === 'recovery' || mode === 'bootloader') args.push(mode);
  return new Promise((resolve, reject) => {
    execFile('adb', args, (err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}
