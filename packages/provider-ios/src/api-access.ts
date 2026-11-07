import { isLoopbackAddress } from '@mdf/shared/loopback';

/**
 * Who may call the iOS provider API.
 *
 * It has no login (install, open URL, crash reports, the action log), so only
 * this machine — the server — may call it. The one exception is the MJPEG preview
 * the browser loads directly: it carries its own one-time ticket.
 */
export function allowedPeer(remoteAddress: string | undefined, method: string | undefined, url: string): boolean {
  if (isLoopbackAddress(remoteAddress)) return true;
  return method === 'GET' && /^\/devices\/[^/?]+\/mjpeg(?:\?|$)/.test(url);
}
