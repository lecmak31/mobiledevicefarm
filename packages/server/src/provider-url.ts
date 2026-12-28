/**
 * Provider URLs built from a device serial.
 *
 * The serial comes from the request path (`/devices/:serial/...`) and ends up in
 * a request the server makes to a provider API, which trusts the server and has
 * no login of its own - so it must never be able to change where that request
 * goes. The format rule lives in @mdf/shared (isDeviceSerial).
 */
import { isDeviceSerial } from '@mdf/shared';

export { isDeviceSerial };

export class InvalidSerialError extends Error {
  constructor() {
    super('Invalid device serial');
  }
}

/** `<base>/devices/<serial>`, with the serial checked and encoded as one path segment. */
export function deviceUrl(base: string, serial: string): string {
  if (!isDeviceSerial(serial)) throw new InvalidSerialError();
  return `${base}/devices/${encodeURIComponent(serial)}`;
}
