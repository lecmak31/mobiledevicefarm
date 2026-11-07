/**
 * A provider that doesn't know its network address (EXTERNAL_HOST empty) announces
 * `ws://:27906/…`. The browser reached the farm by some host — the phones' provider
 * runs on that same machine (the provider APIs answer localhost only), so that host
 * is the right one.
 */
export function withPageHost(url: string, pageHost: string = window.location.hostname): string {
  const m = /^(wss?|https?):\/\/:(\d+)(\/.*)?$/i.exec(url);
  if (!m) return url;
  const host = pageHost.includes(':') && !pageHost.startsWith('[') ? `[${pageHost}]` : pageHost;
  return `${m[1]}://${host}:${m[2]}${m[3] ?? ''}`;
}
