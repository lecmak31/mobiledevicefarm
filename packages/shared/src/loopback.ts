/**
 * Whether a peer address is this machine.
 *
 * The provider APIs (Android 28003, iOS 27905) have no login of their own — the
 * server authenticates and then calls them locally. Anything reaching them from
 * another address bypassed the server, so they answer only loopback peers.
 */
export function isLoopbackAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  const a = address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : address;
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}
