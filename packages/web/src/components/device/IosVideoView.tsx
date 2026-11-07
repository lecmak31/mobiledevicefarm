import { forwardRef, useEffect, useImperativeHandle, useRef, type CanvasHTMLAttributes } from 'react';

/**
 * The iPhone's own H.264 stream (provider-ios video.ts, CoreMediaIO like Vysor),
 * decoded with WebCodecs onto a canvas — ~60 fps instead of WDA's ~14 fps MJPEG.
 *
 * Protocol (provider-ios audio-ws.ts): a JSON `videoConfig` {codec,width,height,
 * description(base64 avcC)} on connect and on every format change (rotation), then
 * binary [type u8][pts u64be µs][AVCC sample], type 2 = keyframe, 3 = delta.
 *
 * `onFail` = no picture (no WebCodecs, socket refused/closed, no frame in time):
 * the parent falls back to MJPEG.
 */

const FIRST_FRAME_MS = 6000;
const MAX_DECODE_QUEUE = 8;

export function webCodecsAvailable(): boolean {
  return typeof window !== 'undefined' && typeof (window as { VideoDecoder?: unknown }).VideoDecoder === 'function';
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Props extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, 'onError'> {
  src: string;
  onSize?: (width: number, height: number) => void;
  onFail?: (reason: string) => void;
  onFirstFrame?: () => void;
}

export const IosVideoView = forwardRef<HTMLCanvasElement, Props>(function IosVideoView(
  { src, onSize, onFail, onFirstFrame, ...canvasProps },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useImperativeHandle(ref, () => canvasRef.current as HTMLCanvasElement);
  // Latest callbacks without reconnecting on every parent render.
  const cb = useRef({ onSize, onFail, onFirstFrame });
  cb.current = { onSize, onFail, onFirstFrame };

  useEffect(() => {
    if (!webCodecsAvailable()) {
      cb.current.onFail?.('no_webcodecs');
      return;
    }
    let closed = false;
    let decoder: VideoDecoder | null = null;
    let waitKey = true;
    let gotFrame = false;
    const fail = (reason: string) => {
      if (closed) return;
      closed = true;
      cb.current.onFail?.(reason);
    };
    const timer = window.setTimeout(() => { if (!gotFrame) fail('no_frame'); }, FIRST_FRAME_MS);
    const ws = new WebSocket(src);
    ws.binaryType = 'arraybuffer';

    const draw = (frame: VideoFrame) => {
      const canvas = canvasRef.current;
      if (canvas) {
        const w = frame.displayWidth;
        const h = frame.displayHeight;
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          cb.current.onSize?.(w, h);
        }
        canvas.getContext('2d')?.drawImage(frame, 0, 0);
      }
      frame.close();
      if (!gotFrame) {
        gotFrame = true;
        window.clearTimeout(timer);
        cb.current.onFirstFrame?.();
      }
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let msg: { type?: string; codec?: string; width?: number; height?: number; description?: string };
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type !== 'videoConfig' || !msg.codec || !msg.description) return;
        try { decoder?.close(); } catch { /* already closed */ }
        decoder = new VideoDecoder({ output: draw, error: () => fail('decoder') });
        decoder.configure({
          codec: msg.codec,
          description: base64ToBytes(msg.description),
          codedWidth: msg.width,
          codedHeight: msg.height,
          optimizeForLatency: true,
        });
        waitKey = true;
        return;
      }
      if (!decoder || decoder.state !== 'configured') return;
      const buf = ev.data as ArrayBuffer;
      if (buf.byteLength < 10) return;
      const view = new DataView(buf);
      const type = view.getUint8(0);
      const key = type === 2;
      // A decoder that fell behind skips to the next keyframe: live beats complete.
      if (decoder.decodeQueueSize > MAX_DECODE_QUEUE) waitKey = true;
      if (waitKey && !key) return;
      waitKey = false;
      decoder.decode(new EncodedVideoChunk({
        type: key ? 'key' : 'delta',
        timestamp: Number(view.getBigUint64(1)),
        data: new Uint8Array(buf, 9),
      }));
    };
    ws.onerror = () => fail('socket');
    ws.onclose = () => fail('closed');

    return () => {
      closed = true;
      window.clearTimeout(timer);
      ws.onclose = null;
      ws.close();
      try { decoder?.close(); } catch { /* already closed */ }
    };
  }, [src]);

  return <canvas ref={canvasRef} data-testid="ios-video" {...canvasProps} />;
});
