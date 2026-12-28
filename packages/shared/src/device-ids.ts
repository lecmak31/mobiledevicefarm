/**
 * Identifiers that travel from a request into file paths and provider URLs.
 *
 * A device serial reaches the provider APIs (which trust the server) and names
 * files on disk; a session id names artifact files. Neither may carry a `/`, a
 * `..` path segment, a query or anything a shell or URL would read.
 *
 * Serials as adb and go-ios report them: Android serials (`RZCW82JZ5EK`,
 * `emulator-5554`), adb over the network (`192.168.1.20:5555`) and iOS UDIDs
 * (`00008150-001131CA1AE1401C`, or 40 hex characters on older iPhones).
 */
const DEVICE_SERIAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Session ids are database UUIDs. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDeviceSerial(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_SERIAL.test(value);
}

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}
