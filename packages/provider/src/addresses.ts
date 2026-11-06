import { networkInterfaces } from 'node:os';

/**
 * Addresses that leave this machine.
 *
 * The provider has two different notions of "host" and confusing them already
 * cost one broken install: `ADB_HOST` says where the provider looks for the adb
 * server (on itself), whereas the screen-stream address is opened by the user's
 * browser, i.e. someone else's computer. There, a loopback address means "look
 * on yourself".
 */

/** Addresses that, on the receiving end, mean "look on yourself". */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0', '']);

/**
 * Interfaces that are almost never a route to the farm.
 *
 * Docker brings up its own bridges, macOS its tunnels and system-service
 * interfaces. An address from such an interface is often reachable only from
 * this machine or from one virtual network — so it would look valid and not
 * work for people.
 */
const SKIPPED = /^(lo|docker|br-|bridge|veth|virbr|vmnet|vnic|utun|awdl|llw|ap\d|anpi)/i;

/** Addresses assigned when DHCP didn't answer — they lead nowhere. */
const AUTOCONFIG = /^169\.254\./;

/**
 * The order in which we reach for interfaces when there are several.
 *
 * Cable before radio, because the machine with the phones is usually wired in
 * permanently and that's the address people are given.
 */
const PRIORITY = [/^en\d/i, /^eth\d/i, /^wl/i];

export interface NetworkCandidate {
  netInterface: string;
  address: string;
}

/**
 * Whether only this same machine can reach the stream at this address.
 *
 * `0.0.0.0` sits here alongside loopback not by mistake: as a listen address it
 * means "all interfaces", but put into the address handed to a browser it leads
 * nowhere.
 */
export function isLoopbackOnly(host: string): boolean {
  return LOOPBACK.has(host.trim().toLowerCase());
}

/**
 * The screen-stream address handed to the browser.
 *
 * By default straight to the provider: `ws://address:port`. Works everywhere the
 * farm runs over plain http — i.e. on the machine it runs on and on an
 * unencrypted network.
 *
 * Behind a TLS reverse proxy it has to differ, and that's not a matter of taste:
 * a page served over https REFUSES to open `ws://` as mixed content, so the
 * stream must go over `wss://`. Then `base` supplies the public address prefix
 * and the port number stays on the end as a path — the proxy uses it to route
 * the connection to the right phone. A single public port (443) instead of seven
 * also gets through corporate firewalls, which usually don't allow traffic on
 * 28004 and up.
 *
 * Without a proxy but with the provider's own certificate, just switching the
 * scheme to `wss://` is enough — the ports stay the same, since it's the same
 * server, only encrypted.
 *
 * The ticket the browser appends is a query parameter, so the path doesn't get
 * in its way.
 */
export function buildStreamUrl(
  host: string,
  port: number,
  base?: string,
  encrypted = false
): string {
  const publicInfo = base?.trim().replace(/\/+$/, '');
  if (publicInfo) return `${publicInfo}/${port}`;
  return `${encrypted ? 'wss' : 'ws'}://${host}:${port}`;
}

/**
 * This machine's addresses that have a chance of being reachable from the
 * network.
 *
 * We return a list, not a single address, so that at startup we can say not just
 * "I picked this one" but also "these were the options". A bad guess with several
 * NICs is then visible in the log right away, rather than only after someone
 * reports their preview doesn't work.
 */
export function networkCandidates(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()
): NetworkCandidate[] {
  const found: NetworkCandidate[] = [];

  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!addresses || SKIPPED.test(name)) continue;

    for (const address of addresses) {
      // `family` can be a number (older Node) or a string — check both.
      const isV4 = address.family === 'IPv4' || (address.family as unknown as number) === 4;
      if (!isV4 || address.internal) continue;
      if (AUTOCONFIG.test(address.address)) continue;

      found.push({ netInterface: name, address: address.address });
    }
  }

  return found.sort((a, b) => rank(a.netInterface) - rank(b.netInterface));
}

function rank(name: string): number {
  const slotPos = PRIORITY.findIndex((pattern) => pattern.test(name));
  return slotPos === -1 ? PRIORITY.length : slotPos;
}

/**
 * The address the provider announces to browsers when nobody supplied one.
 *
 * Typing an IP into a file was the only thing separating a fresh install from a
 * working preview — and the machine knows its own address. The `EXTERNAL_HOST`
 * setting still wins, because only a human knows about things the interfaces
 * don't reveal: NAT, a DNS name, entry via VPN.
 *
 * No candidate (a machine with no network) returns `null` — then loopback and a
 * startup warning remain, instead of a made-up address.
 */
export function detectNetworkAddress(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()
): string | null {
  return networkCandidates(interfaces)[0]?.address ?? null;
}

/**
 * The address the provider announces right now.
 *
 * Detecting once, at startup, lasted exactly until the first network change: a
 * laptop moved between Wi-Fi networks kept announcing the old address, so the
 * preview sat at "connecting" even though phones, provider and server all worked
 * fine. So we compute the address on every device-state announcement.
 *
 * Short-lived cache, because `networkInterfaces()` calls the kernel and every
 * device announces its state every five seconds — with a dozen-odd phones that's
 * several calls a second for no gain.
 */
const CACHE_TTL_MS = 15_000;

let memory: { address: string; expiresAt: number } | null = null;

export function externalAddress(
  now: number = Date.now(),
  detect: () => string | null = detectNetworkAddress
): string {
  // The setting from the file can't change without a process restart, so there's
  // nothing to refresh — and we never want detection to override it.
  const fromFile = process.env.EXTERNAL_HOST?.trim();
  if (fromFile) return fromFile;

  if (memory && memory.expiresAt > now) return memory.address;

  const address = detect() ?? '127.0.0.1';
  memory = { address, expiresAt: now + CACHE_TTL_MS };
  return address;
}

/** For tests: forget the cached address. */
export function forgetAddress(): void {
  memory = null;
}
