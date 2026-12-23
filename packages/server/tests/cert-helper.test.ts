import { describe, it, expect } from 'vitest';
import { caPath, farmUrl, renderHelpPage } from '../src/cert-helper.js';

/**
 * The certificate page.
 *
 * The farm over https is unreachable for someone who doesn't have the
 * certificate yet — and the certificate lives on the farm. This page breaks
 * that chicken-and-egg: it serves over plain http, hands out the file and says
 * what to do with it.
 */
describe('Certificate page', () => {
  it('looks for the CA next to the farm certificate', () => {
    // This is how `ops/cert.sh` leaves them — nothing to configure anywhere.
    expect(caPath('/opt/farma/var/tls/farm.crt')).toBe('/opt/farma/var/tls/ca.crt');
  });

  it('builds the farm address from the host the request came in on', () => {
    // So the page works regardless of the machine's address and there's nothing
    // to type in anywhere.
    expect(farmUrl('192.0.2.10:28099', 28001)).toBe('https://192.0.2.10:28001');
  });

  it('does not redirect back to its own port', () => {
    // Redirecting to the helper's port would loop the person back to this page.
    expect(farmUrl('192.0.2.10:28099', 28001)).not.toContain('28099');
  });

  it('handles a header without a port', () => {
    expect(farmUrl('farma', 28001)).toBe('https://farma:28001');
    expect(farmUrl(undefined, 28001)).toBe('https://localhost:28001');
  });

  it('gives the download file and the farm address', () => {
    const html = renderHelpPage('https://192.0.2.10:28001', 'pl');
    expect(html).toContain('href="/ca.crt"');
    expect(html).toContain('https://192.0.2.10:28001');
  });

  it('gives steps for macOS and Windows, without other systems', () => {
    const html = renderHelpPage('https://x:28001', 'pl');
    expect(html).toContain('macOS');
    expect(html).toContain('Windows');
    expect(html).not.toContain('iPhone');
    expect(html).not.toContain('Firefox');
    expect(html).not.toContain('Android');
  });

  it('speaks English when the browser does not ask for Polish', () => {
    expect(renderHelpPage('https://x:28001', 'en')).toContain('one-time step per device');
  });
});
