import { withPageHost } from './stream-host';

/**
 * Where the full Chrome DevTools opens. Both the frontend and its CDP socket live
 * on the phone's stream port: the provider serves the frontend build matching the
 * WebView's Chromium revision at `/devtools-ui/@<rev>/`, and pipes
 * `/devtools/<ticket>` to the page. Same origin, so the frontend's CSP
 * (connect-src 'self') admits the socket, over http or https alike.
 *
 *  - `hosted`: that page; null when the revision is unknown.
 *  - `bundled`: the frontend built into the user's Chrome — a fallback that works
 *    offline, but a web page can't open `devtools://` links, so it's pasted into
 *    the address bar.
 */
export function devtoolsUrls(
  streamUrl: string,
  ticket: string,
  revision: string | null,
  pageHost?: string
): { hosted: string | null; bundled: string } {
  const ws = new URL(withPageHost(streamUrl, pageHost));
  const secure = ws.protocol === 'wss:';
  const target = `${ws.host}/devtools/${encodeURIComponent(ticket)}`;
  const param = `${secure ? 'wss' : 'ws'}=${target}`;
  const hosted =
    revision && /^[0-9a-f]{7,40}$/.test(revision)
      ? `${secure ? 'https' : 'http'}://${ws.host}/devtools-ui/@${revision}/inspector.html?${param}`
      : null;
  return { hosted, bundled: `devtools://devtools/bundled/inspector.html?${param}` };
}
