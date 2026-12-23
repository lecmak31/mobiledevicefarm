import { describe, it, expect } from 'vitest';
import { decoderUnavailableReason } from '../src/components/device/ScreenViewer.js';

/**
 * Why the preview has no decoder.
 *
 * WebCodecs is available only in a secure context: over HTTPS or via `localhost`.
 * A farm opened from the network over plain `http://host:port` doesn't meet that
 * condition and `window.VideoDecoder` doesn't exist — in EVERY modern browser.
 * Measured on this farm: `http://localhost:28000` gives a secure context and a
 * decoder, `http://192.168.1.123:28001` neither.
 *
 * So the message must distinguish two different situations, because they lead to
 * two different actions: change the address or change the browser.
 */
describe('Missing decoder reason', () => {
  it('over plain http it talks about the address, not the browser', () => {
    // Sending someone for a newer browser when the address is the problem is a
    // dead end — a newer browser would behave exactly the same.
    expect(decoderUnavailableReason(false)).toBe('viewer.needsSecureContext');
  });

  it('in a secure context it keeps the "not supported" reason', () => {
    // Here the fault really is the browser's: the context is fine, but there's
    // no decoder.
    expect(decoderUnavailableReason(true)).toBe('viewer.noWebCodecs');
  });
});
