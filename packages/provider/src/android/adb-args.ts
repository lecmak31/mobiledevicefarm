import { execFileSync } from 'node:child_process';

/**
 * Safe adb invocations for values that come from users or from the phone.
 *
 * These used to be `execSync` template strings: a forward/reverse spec, a file
 * path or a DevTools socket name went through /bin/sh, so `tcp:1;<cmd>` (or a
 * socket an app named with `$(…)`) ran a command on the farm machine.
 */

/** adb with arguments passed as argv — no shell, nothing to inject. */
export function adb(serial: string, ...args: string[]): Buffer {
  return execFileSync('adb', ['-s', serial, ...args], { stdio: 'pipe' });
}

/** Abstract socket / spec names: what Android and adb actually use. */
const NAME = /^[A-Za-z0-9_.-]{1,108}$/;

/** A safe abstract socket name (DevTools sockets are found on the phone). */
export function isSafeSocketName(name: string): boolean {
  return NAME.test(name);
}

function tcpPort(spec: string): number | null {
  const m = /^tcp:(\d{1,5})$/.exec(spec);
  if (!m) return null;
  const port = Number(m[1]);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Ports on the farm machine a phone must never reach through `adb reverse`
 * (nor a forward squat on): the adb server itself (5037 = control of every
 * phone), Postgres, Redis, and the farm's own services, whose provider APIs
 * trust localhost and have no login.
 */
export function isFarmPort(port: number): boolean {
  return (
    port < 1024 ||
    port === 5037 ||
    port === 5432 ||
    port === 5433 ||
    port === 6379 ||
    (port >= 27900 && port <= 28199)
  );
}

/** Device-side end (forward remote / reverse remote): tcp, abstract socket, jdwp. */
export function isDeviceSpec(spec: string): boolean {
  if (tcpPort(spec) !== null) return true;
  if (/^jdwp:\d{1,7}$/.test(spec)) return true;
  const abs = /^localabstract:(.+)$/.exec(spec);
  return !!abs && NAME.test(abs[1]);
}

/** Host-side end (forward local / reverse local): a tcp port outside the farm's own. */
export function isHostSpec(spec: string): boolean {
  const port = tcpPort(spec);
  return port !== null && !isFarmPort(port);
}

/** Quote one argument for the phone's /system/bin/sh (adb shell joins argv into one line). */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
