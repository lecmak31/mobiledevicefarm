/**
 * Dead entries in the go-ios tunnel agent (`GET :60105/tunnels`).
 *
 * After the phone re-enumerates (the CoreMediaIO capture's USB switch, a replug)
 * the agent can keep reporting a userspace tunnel port nothing listens on; every
 * `ios runwda` then fails with "connection refused" until the agent restarts.
 */
export async function staleTunnelPorts(
  isListening: (port: number) => Promise<boolean>,
  fetchImpl: typeof fetch = fetch
): Promise<number[]> {
  const res = await fetchImpl('http://127.0.0.1:60105/tunnels', { signal: AbortSignal.timeout(2000) });
  if (!res.ok) return [];
  const list = (await res.json()) as unknown;
  if (!Array.isArray(list)) return [];
  const ports = list
    .map((t) => (t && typeof t === 'object' ? (t as { userspaceTunPort?: unknown }).userspaceTunPort : undefined))
    .filter((p): p is number => typeof p === 'number' && p > 0);
  const stale: number[] = [];
  for (const port of ports) if (!(await isListening(port))) stale.push(port);
  return stale;
}
