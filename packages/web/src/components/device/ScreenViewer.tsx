import { notifyError } from '../../lib/notices.js';
import { useEffect, useRef, useState, useCallback } from 'react';
import { getToken, deviceApi, type InspectFraction } from '../../lib/api.js';
import { useT } from '../../lib/i18n/index.js';
import type { TranslationKey } from '../../lib/i18n/index.js';
import { planAudioPlayback } from './audio-schedule.js';
// Everything the preview can't convey — screen shape and color transforms.
// One file, one switch; removing this import and the two tags below is enough
// to drop it all along with polling the phone.
import {
  useScreenPresentation,
  ScreenOverlay,
  TransformBadge,
  imageFilter,
  combinedMatrix,
  frameRadius,
} from './ScreenPresentation.js';
import { colorFilterWebGL } from './color-filter-webgl.js';

// Must match provider's scrcpy-stream-parser constants
const PACKET_CONFIG = 0;
const PACKET_KEYFRAME = 1;
const PACKET_DELTA = 2;

// Frame border thickness in px — must match the `border-4` class below.
// `frameRadius` adds it so the frame's inner clip has the mask radius
// (otherwise a dark arc remains in the corner).
const FRAME_BORDER = 4;
const PACKET_AUDIO = 3;

/**
 * Resume the stream after a drop (phone vanished, device restart). Without this
 * the preview stayed dead until a manual re-entry. The interval and the retry cap
 * together give ~3 min of retrying — enough slack for a phone restart.
 */
const RETRY_MS = 3000;
const MAX_RETRIES = 60;
const WS_HEADER_SIZE = 9;

interface ScreenViewerProps {
  streamUrl: string;
  serial?: string;
  onConnected?: (width: number, height: number) => void;
  onDisconnected?: () => void;
  /**
   * Session end announced by the provider (WebSocket closed with code 4001). This
   * is NOT an ordinary disconnect (network, phone vanishing) — the session was
   * released or expired, so the window should back out of the preview, not wait.
   */
  onSessionEnded?: () => void;
  /**
   * Audio controlled from outside.
   *
   * In the main window the toggle sits in the tool panel with the rest of the
   * screen controls — under the preview it duplicated what's beside it. The
   * standalone window has no panels, so when there's no external control the
   * preview shows its own button; otherwise audio couldn't be turned on there.
   */
  audioEnabled?: boolean;
  onAudioToggle?: (enabled: boolean) => void;
  /**
   * How much of the window width the preview may take (0..1).
   *
   * The control screen shares space with the tool panel, so it limits the preview;
   * the standalone window shows just the phone and takes everything.
   */
  maxWidthShare?: number;
  /** Orientation from the real frame size — 'pion' (portrait) or 'poziom' (landscape). */
  onOrientation?: (orientation: 'pion' | 'poziom') => void;
  /**
   * WebView inspector mode. While on, a click on the screen does NOT tap the phone
   * — it reports the point (screen fraction 0..1) to pick the element under it, and
   * `inspectHighlight` paints the matched element's box over the preview. Scroll
   * still passes through, so you can reach off-screen elements before picking.
   */
  inspectMode?: boolean;
  onInspectPoint?: (x: number, y: number) => void;
  inspectHighlight?: InspectFraction | null;
}

/**
 * Live screen viewer with proper H.264 decoding via WebCodecs.
 *
 * Provider sends structured binary WebSocket messages:
 *   [type: u8][pts: u64be][h264_annex_b_data: bytes]
 *
 * Decoder state machine:
 *   unconfigured → (config packet with SPS) → configured → (keyframe) → decoding
 */
export default function ScreenViewer({
  streamUrl,
  serial,
  onConnected,
  onDisconnected,
  onSessionEnded,
  audioEnabled: externalAudio,
  onAudioToggle,
  maxWidthShare = 1,
  onOrientation,
  inspectMode = false,
  onInspectPoint,
  inspectHighlight,
}: ScreenViewerProps) {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [connected, setConnected] = useState(false);
  const [screenSize, setScreenSize] = useState({ width: 0, height: 0 });
  // Orientation from the real frame size — the provider resends dimensions on
  // rotation, so it always matches what's actually on screen.
  useEffect(() => {
    if (!onOrientation || !screenSize.width || !screenSize.height) return;
    onOrientation(screenSize.width > screenSize.height ? 'poziom' : 'pion');
  }, [screenSize.width, screenSize.height, onOrientation]);
  const presentation = useScreenPresentation(serial);
  /*
    Color simulation runs on the GPU (WebGL shader, `matrix`), not via a canvas
    `filter` style. The reason is measured: when a hardware decoder feeds the
    canvas, Chrome can hand it straight to the compositor, which doesn't understand
    `url(#…)` filters and simply skips them — the badge said "preview simulates"
    while the image stayed untouched. The shader applies the matrix itself, so
    pixels reach the screen already converted, reliably, even with many phones at
    once.

    `filter` (the same matrix as an SVG filter) remains as a fallback for machines
    without WebGL, going the same way through the buffer. The buffer is needed on
    both paths: the frame lands in it raw (which is also how we sample the protected
    screen), and only from it do we draw to the screen, so a toggle on a still image
    shows immediately, without waiting for the next frame, which may not come.
  */
  const filter = imageFilter(presentation);
  const filterRef = useRef<string | undefined>(undefined);
  filterRef.current = filter;
  // 4×5 matrix for the shader; `matrixKey` (a stable string) wakes the redraw
  // effect only on a real change, not every render.
  const matrix = combinedMatrix(presentation);
  const matrixKey = matrix ? JSON.stringify(matrix) : '';
  const matrixRef = useRef<number[][] | null>(null);
  matrixRef.current = matrix;
  const bufferRef = useRef<HTMLCanvasElement | null>(null);

  // Draws the buffer onto the visible canvas with color simulation: WebGL shader
  // first (reliable, accelerated), and when unavailable — SVG filter via `ctx.filter`.
  const drawWithFilter = useCallback(
    (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, buffer: HTMLCanvasElement) => {
      const matrixNow = matrixRef.current;
      if (matrixNow) {
        const gl = colorFilterWebGL();
        if (gl.available) {
          const result = gl.apply2(buffer, matrixNow, canvas.width, canvas.height);
          if (result) {
            ctx.filter = 'none';
            ctx.drawImage(result, 0, 0, canvas.width, canvas.height);
            return;
          }
        }
      }
      ctx.filter = filterRef.current ?? 'none';
      ctx.drawImage(buffer, 0, 0, canvas.width, canvas.height);
    },
    []
  );
  /**
   * A FLAG_SECURE screen (login, payments) is rendered by scrcpy as black — with no
   * flag in the stream, so we detect it from the image. Refs because we compute in
   * the decoder callback and don't want a re-render per frame; state changes only
   * when the black persists or clears.
   */
  const [protectedScreen, setProtectedScreen] = useState(false);
  const protectedRef = useRef(false);
  const sampleRef = useRef<HTMLCanvasElement | null>(null);
  const sampleCounterRef = useRef(0);
  const blacksInRowRef = useRef(0);
  const [status, setStatus] = useState<TranslationKey>('viewer.connecting');
  /** First frame arrived. Deliberately a boolean, not a counter — see below. */
  const [hasVideo, setHasVideo] = useState(false);
  /** Stream-resume attempt counter (reset after a successful connection) and the
   *  retry trigger — changing it re-runs the effect from scratch. */
  const attemptsRef = useRef(0);
  const [retry, setRetry] = useState(0);
  const [internalAudio, setInternalAudio] = useState(false);
  const drivenExternally = onAudioToggle !== undefined;
  const audioEnabled = drivenExternally ? Boolean(externalAudio) : internalAudio;
  const setAudioEnabled = drivenExternally ? onAudioToggle : setInternalAudio;

  /**
   * Changing the stream means changing the device — the previous connection's state
   * must disappear at once, before the new WebSocket says anything. Correcting state
   * during render on a prop change is the recommended React pattern; doing the same
   * in an effect causes an extra, cascading render.
   */
  const [renderedUrl, setRenderedUrl] = useState(streamUrl);
  if (renderedUrl !== streamUrl) {
    setRenderedUrl(streamUrl);
    setConnected(false);
    setHasVideo(false);
    setStatus('viewer.connecting');
    attemptsRef.current = 0; // new URL = fresh retry budget
  }

  /**
   * We keep the props in a ref because the parent usually passes them as arrow
   * functions created on every render. In the effect's dependency array they would
   * tear down and reopen the WebSocket after every render.
   */
  const callbacksRef = useRef({ onConnected, onDisconnected, onSessionEnded });
  useEffect(() => {
    callbacksRef.current = { onConnected, onDisconnected, onSessionEnded };
  });

  /** Same for audio: the toggle must not restart the video stream. */
  const audioEnabledRef = useRef(audioEnabled);
  useEffect(() => {
    audioEnabledRef.current = audioEnabled;
  }, [audioEnabled]);

  useEffect(() => {
    if (!streamUrl) return;

    // All stream handling lives inside the effect because its lifetime is the
    // connection's lifetime. Kept outside, it was recreated on every render and
    // closed over stale state.
    let isFirstMessage = true;
    let width = 0;
    let height = 0;

    let decoder: VideoDecoder | null = null;
    let decoderState: 'unconfigured' | 'configured' | 'decoding' = 'unconfigured';
    let configData: Uint8Array | null = null;
    let sawFirstFrame = false;

    let audioCtx: AudioContext | null = null;
    let audioDecoder: AudioDecoder | null = null;
    let nextAudioTime = 0;
    /**
     * Chunks already handed off for playback.
     *
     * We keep them so we can drop a backlog — just moving the timestamp won't help,
     * because chunks scheduled earlier would still play and overlap the current audio.
     */
    let scheduledAudio: AudioBufferSourceNode[] = [];

    function createDecoder() {
      const canvas = canvasRef.current;
      if (!canvas) return;

      decoder = new VideoDecoder({
        output: (frame) => {
          const ctx = canvas.getContext('2d');
          if (ctx) {
            if (!bufferRef.current) bufferRef.current = document.createElement('canvas');
            const buffer = bufferRef.current;
            if (buffer.width !== canvas.width || buffer.height !== canvas.height) {
              buffer.width = canvas.width;
              buffer.height = canvas.height;
            }
            const bctx = buffer.getContext('2d');
            if (bctx) {
              bctx.drawImage(frame, 0, 0, buffer.width, buffer.height);
              drawWithFilter(ctx, canvas, buffer);
              // Protected-screen detection: we sample the raw buffer (before the
              // simulation filter) rarely — every 15th frame — and only light the
              // badge after three blacks in a row (~1.5 s); one brighter pixel
              // clears it at once. This can't tell a protected screen from a truly
              // black one with certainty, so the badge is a hint.
              if (++sampleCounterRef.current % 15 === 0) {
                if (blackSample(buffer, sampleRef)) {
                  if (++blacksInRowRef.current >= 3 && !protectedRef.current) {
                    protectedRef.current = true;
                    setProtectedScreen(true);
                  }
                } else {
                  blacksInRowRef.current = 0;
                  if (protectedRef.current) {
                    protectedRef.current = false;
                    setProtectedScreen(false);
                  }
                }
              }
            } else {
              ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
            }
          }
          frame.close();

          // There used to be a frame counter bumped via setState — a full React
          // render 30–60 times a second, just to show the overlay until the first
          // frame. A single flip is enough.
          if (!sawFirstFrame) {
            sawFirstFrame = true;
            setHasVideo(true);
          }

          if (decoderState === 'configured') {
            decoderState = 'decoding';
            setStatus('viewer.streaming');
          }
        },
        error: (err) => {
          console.warn('VideoDecoder error:', err);
          // Decoder reset — it resyncs on the next config + keyframe.
          decoderState = 'unconfigured';
          setStatus('viewer.decoderError');
        },
      });
    }

    function handleAudioPacket(opusData: Uint8Array) {
      if (!audioEnabledRef.current) return;

      // AudioContext may only be created after a user gesture — and one just
      // happened, since audio is turned on with a button.
      if (!audioCtx) {
        try {
          audioCtx = new AudioContext({ sampleRate: 48000 });
        } catch {
          return;
        }
      }

      const ctx = audioCtx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      if (!('AudioDecoder' in window)) return;

      if (!audioDecoder) {
        try {
          audioDecoder = new AudioDecoder({
            output: (audioData) => {
              const numberOfChannels = audioData.numberOfChannels;
              const numberOfFrames = audioData.numberOfFrames;
              const buffer = ctx.createBuffer(
                numberOfChannels,
                numberOfFrames,
                audioData.sampleRate
              );

              for (let ch = 0; ch < numberOfChannels; ch++) {
                const channelData = new Float32Array(numberOfFrames);
                audioData.copyTo(channelData, { planeIndex: ch, format: 'f32-planar' });
                buffer.copyToChannel(channelData, ch);
              }
              audioData.close();

              const source = ctx.createBufferSource();
              source.buffer = buffer;
              source.connect(ctx.destination);

              const plan = planAudioPlayback(ctx.currentTime, nextAudioTime, buffer.duration);
              if (plan.dropBacklog) {
                for (const old of scheduledAudio) {
                  try {
                    old.stop();
                  } catch {
                    // The chunk may have already finished — nothing to stop.
                  }
                }
                scheduledAudio = [];
              }

              source.start(plan.playAt);
              nextAudioTime = plan.nextTime;

              scheduledAudio.push(source);
              source.onended = () => {
                scheduledAudio = scheduledAudio.filter((s) => s !== source);
              };
            },
            error: () => {},
          });

          audioDecoder.configure({
            codec: 'opus',
            sampleRate: 48000,
            numberOfChannels: 2,
          });
        } catch {
          audioDecoder = null;
          return;
        }
      }

      try {
        audioDecoder.decode(
          new EncodedAudioChunk({
            type: 'key',
            timestamp: performance.now() * 1000,
            data: opusData,
          })
        );
      } catch {}
    }

    function handleVideoPacket(buffer: ArrayBuffer) {
      const view = new DataView(buffer);
      const packetType = view.getUint8(0);
      // PTS in bytes 1-8 (BigUInt64BE)
      const ptsHigh = view.getUint32(1);
      const ptsLow = view.getUint32(5);
      const pts = ptsHigh * 0x100000000 + ptsLow; // microseconds

      const h264Data = new Uint8Array(buffer, WS_HEADER_SIZE);

      if (packetType === PACKET_AUDIO) {
        handleAudioPacket(h264Data);
        return;
      }

      if (!decoder) return;

      if (packetType === PACKET_CONFIG) {
        const codecString = extractCodecString(h264Data);

        if (decoder.state === 'configured') {
          decoder.reset();
        }

        // SPS/PPS must be prepended to the keyframe, so we remember it.
        configData = new Uint8Array(h264Data);

        try {
          decoder.configure({ codec: codecString, optimizeForLatency: true });
        } catch (err) {
          console.warn('VideoDecoder configure failed:', err);
        }

        decoderState = 'configured';
        setStatus('viewer.configured');
        return;
      }

      if (decoderState === 'unconfigured') {
        // Skip frames until the config packet.
        return;
      }

      if (packetType === PACKET_KEYFRAME) {
        let frameData: Uint8Array;
        if (configData) {
          frameData = new Uint8Array(configData.length + h264Data.length);
          frameData.set(configData, 0);
          frameData.set(h264Data, configData.length);
        } else {
          frameData = h264Data;
        }

        try {
          decoder.decode(
            new EncodedVideoChunk({ type: 'key', timestamp: pts, data: frameData })
          );
        } catch {}
        return;
      }

      if (packetType === PACKET_DELTA) {
        if (decoderState !== 'decoding') return;
        try {
          decoder.decode(
            new EncodedVideoChunk({ type: 'delta', timestamp: pts, data: h264Data })
          );
        } catch {}
      }
    }

    // The ticket must be fetched BEFORE connecting, and that's async — hence the
    // flag, so a response arriving after the component unmounts doesn't open a
    // socket nobody needs.
    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    // Resume the stream after a drop until the phone comes back. Each retry is a
    // fresh run of the effect (new decoder, clean counters), so bumping state is
    // enough. The cap guards against an endless carousel when the phone never returns.
    function scheduleRetry() {
      if (cancelled || reconnectTimer || attemptsRef.current >= MAX_RETRIES) return;
      attemptsRef.current += 1;
      reconnectTimer = setTimeout(() => setRetry((n) => n + 1), RETRY_MS);
    }

    async function connect() {
      let ticket: string;
      try {
        ({ ticket } = await deviceApi.streamTicket(serial ?? ''));
      } catch (err: any) {
        // 403 means "you no longer hold the device" — usually because someone took
        // it over in another window. That's different from a network failure, and a
        // shared message sent people looking in the wrong place. So: 403 → no point
        // retrying; other errors (network, phone briefly offline on restart) we retry.
        if (err?.status === 403) {
          setStatus('viewer.sessionLost');
          return;
        }
        setStatus('viewer.noTicket');
        scheduleRetry();
        return;
      }
      if (cancelled) return;

      const url = new URL(streamUrl);
      url.searchParams.set('ticket', ticket);
      ws = new WebSocket(url.toString());
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;
      attachHandlers(ws);
    }

    function attachHandlers(ws: WebSocket) {

    ws.onopen = () => {
      setConnected(true);
      setStatus('viewer.connected');
    };

    ws.onmessage = (event) => {
      // JSON with the image size. It arrives at the start, and since scrcpy 4.x also
      // on screen rotation — so we handle it every time, not only as the first
      // message. Without this, after a rotation the canvas kept the old proportions
      // and the image was stretched.
      if (typeof event.data === 'string') {
        try {
          const info = JSON.parse(event.data);

          /**
           * The provider says outright there will be no image.
           *
           * A failed stream start used to look just like a slow one: "waiting for a
           * frame" hung forever while the phone and farm were healthy. A waiting
           * message gives no reason to try again — yet re-entering was exactly what
           * fixed it.
           */
          if (info.type === 'streamError') {
            // The phone may be offline during a restart — we retry until it returns.
            setStatus('viewer.streamFailed');
            scheduleRetry();
            return;
          }

          width = info.screenWidth || 800;
          height = info.screenHeight || 600;
          setScreenSize({ width, height });

          const canvas = canvasRef.current;
          if (canvas) {
            canvas.width = width;
            canvas.height = height;
          }

          if (isFirstMessage) {
            callbacksRef.current.onConnected?.(width, height);
            attemptsRef.current = 0; // stream is back — clear the retry counter
            isFirstMessage = false;

            if ('VideoDecoder' in window) {
              createDecoder();
              setStatus('viewer.waitingKeyframe');
            } else {
              setStatus(decoderUnavailableReason());
            }
          }
        } catch {}
        return;
      }
      isFirstMessage = false;

      if (event.data instanceof ArrayBuffer && event.data.byteLength > WS_HEADER_SIZE) {
        handleVideoPacket(event.data);
      }
    };

    ws.onclose = (event) => {
      setConnected(false);
      setStatus('viewer.disconnected');
      callbacksRef.current.onDisconnected?.();
      // 4001 = the provider closed the stream because the session ended (release or
      // expiry). An ordinary drop (network, phone) has a different code and doesn't
      // enter here — then the window should wait, not flee.
      if (event.code === 4001) {
        callbacksRef.current.onSessionEnded?.();
        return;
      }
      // Ordinary drop (network, phone vanishing, restart) → we retry.
      scheduleRetry();
    };

    ws.onerror = () => {
      if (ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED) {
        setStatus('viewer.connectionError');
      }
    };

    }

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
      wsRef.current = null;
      if (decoder && decoder.state !== 'closed') {
        try {
          decoder.close();
        } catch {}
      }
      decoder = null;
      if (audioDecoder && audioDecoder.state !== 'closed') {
        try {
          audioDecoder.close();
        } catch {}
      }
      audioDecoder = null;
      for (const source of scheduledAudio) {
        try {
          source.stop();
        } catch {
          // As above: it may have already finished.
        }
      }
      scheduledAudio = [];
      audioCtx?.close().catch(() => {});
      audioCtx = null;
    };
  }, [streamUrl, retry]);

  // Multi-touch input — map browser pointerId to stable touch finger IDs (0, 1, 2...)
  const pointerMapRef = useRef<Map<number, number>>(new Map());
  const nextFingerIdRef = useRef(0);
  // APK drag & drop
  const [dragOver, setDragOver] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null); // filename or null

  // Pinch simulation: Alt/Option + mouse drag — finger 0 at anchor, finger 1 follows mouse
  const pinchAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const [pinchMode, setPinchMode] = useState(false);
  const sendRawTouch = useCallback(
    (action: string, x: number, y: number, pointerId: number) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'touch',
          action,
          x: Math.max(0, Math.min(1, x)),
          y: Math.max(0, Math.min(1, y)),
          pointerId,
        })
      );
    },
    []
  );

  const sendTouch = useCallback(
    (action: string, e: React.PointerEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width;
      const y = (e.clientY - rect.top) / rect.height;

      // Inspector mode: a click PICKS the element under it instead of tapping the
      // phone. Only the initial press matters; move/up are swallowed so a drag
      // can't turn into a swipe on the app.
      if (inspectMode) {
        if (action === 'down') {
          onInspectPoint?.(Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y)));
        }
        return;
      }

      // Alt/Option + mouse = pinch simulation
      if (e.pointerType === 'mouse' && e.altKey) {
        if (action === 'down') {
          // Anchor point = click position, both fingers start here
          pinchAnchorRef.current = { x, y };
          setPinchMode(true);
          sendRawTouch('down', x, y, 0); // finger 0 at anchor
          sendRawTouch('down', x, y, 1); // finger 1 at same point
        } else if (action === 'move' && pinchAnchorRef.current) {
          // Finger 1 follows mouse, finger 0 mirrors opposite from anchor
          const anchor = pinchAnchorRef.current;
          const mirrorX = 2 * anchor.x - x;
          const mirrorY = 2 * anchor.y - y;
          sendRawTouch('move', mirrorX, mirrorY, 0);
          sendRawTouch('move', x, y, 1);
        } else if (action === 'up' && pinchAnchorRef.current) {
          const anchor = pinchAnchorRef.current;
          const mirrorX = 2 * anchor.x - x;
          const mirrorY = 2 * anchor.y - y;
          sendRawTouch('up', mirrorX, mirrorY, 0);
          sendRawTouch('up', x, y, 1);
          pinchAnchorRef.current = null;
          setPinchMode(false);
        }
        return;
      }

      // End pinch if Alt released mid-drag
      if (pinchAnchorRef.current && action === 'up') {
        sendRawTouch('up', pinchAnchorRef.current.x, pinchAnchorRef.current.y, 0);
        sendRawTouch('up', x, y, 1);
        pinchAnchorRef.current = null;
        setPinchMode(false);
        return;
      }

      let pointerId: number;
      if (e.pointerType === 'mouse') {
        pointerId = -1;
      } else {
        if (action === 'down') {
          const fingerId = nextFingerIdRef.current++;
          pointerMapRef.current.set(e.pointerId, fingerId);
          pointerId = fingerId;
        } else {
          pointerId = pointerMapRef.current.get(e.pointerId) ?? 0;
          if (action === 'up') {
            pointerMapRef.current.delete(e.pointerId);
            if (pointerMapRef.current.size === 0) {
              nextFingerIdRef.current = 0;
            }
          }
        }
      }

      sendRawTouch(action, x, y, pointerId);
    },
    [sendRawTouch, inspectMode, onInspectPoint]
  );

  /**
   * Frame size computed explicitly, in pixels.
   *
   * CSS used to do it: `aspect-ratio` plus `max-*` limits. The frame came out right,
   * but the COLUMN around it took its width from how much the frame COULD occupy
   * (640 px), not how much it actually did. The result depended on the window:
   * either a strip of dead space beside the phone, or a squeezed tool panel with cut
   * tabs. With explicit dimensions every parent hugs the phone, since there's
   * nothing left to guess.
   */
  const [areaHeight, setAreaHeight] = useState(0);
  const [windowWidth, setWindowWidth] = useState(
    typeof window === 'undefined' ? 1280 : window.innerWidth
  );
  // A simulation toggle must show immediately, even when the phone screen is still
  // and no next frame comes. The buffer holds the last raw frame, so redrawing it
  // with the new filter is enough.
  useEffect(() => {
    const canvas = canvasRef.current;
    const buffer = bufferRef.current;
    if (!canvas || !buffer || !buffer.width) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawWithFilter(ctx, canvas, buffer);
  }, [filter, matrixKey, drawWithFilter]);

  const areaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;

    // We observe height, not width: the area's width depends on the frame, so
    // measuring it here would loop the layout.
    const observer = new ResizeObserver(([entry]) => {
      setAreaHeight(entry.contentRect.height);
    });
    observer.observe(el);

    const onWindowChange = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onWindowChange);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onWindowChange);
    };
  }, []);

  const dims = (() => {
    if (!areaHeight) return null;
    // 46/100 is a typical phone's aspect ratio — used only for the first frame,
    // before the stream says how it really is.
    const ratio =
      screenSize.width && screenSize.height
        ? screenSize.width / screenSize.height
        : 0.46;

    let height = areaHeight;
    let width = height * ratio;

    // A phone/tablet in landscape is wide and short — at a ~0.28 share it became an
    // unwatchable strip. Then we give it AT LEAST half the window width and drop the
    // hard 640 px limit that cropped it on a big screen. Portrait stays as it was.
    const horizontal = ratio > 1;
    const share = horizontal ? Math.max(maxWidthShare, 0.5) : maxWidthShare;
    const limit = horizontal
      ? Math.max(200, windowWidth * share)
      : Math.max(200, Math.min(640, windowWidth * share));
    if (width > limit) {
      width = limit;
      height = width / ratio;
    }
    return { width: Math.round(width), height: Math.round(height) };
  })();

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (!serial) return;

    const file = e.dataTransfer.files[0];
    if (!file || !file.name.endsWith('.apk')) {
      notifyError(t('control.apkOnly'));
      return;
    }

    setInstalling(file.name);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const token = getToken();
      const res = await fetch(`/api/v1/devices/${serial}/install`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      if (!res.ok) throw new Error('Install failed');
    } catch (err) {
      notifyError(t('control.installFailed', { name: file.name }), err);
    } finally {
      setInstalling(null);
    }
  }

  // The column takes the full available height and centers its content: in portrait
  // the phone fills it anyway, but after rotation the frame is short and would hang
  // at the top edge with emptiness below.
  return (
    <div
      className="flex flex-col items-center justify-center flex-1 min-h-0"
      style={{ width: dims?.width }}
    >
      <TransformBadge presentation={presentation} />

      <div
        ref={areaRef}
        className="flex-1 min-h-0 w-full flex items-center justify-center"
      >
      <div
        className="relative bg-black rounded-2xl overflow-hidden shadow-2xl border-4 border-gray-800"
        style={{
          width: dims?.width,
          height: dims?.height,
          flexShrink: 0,
          borderColor: dragOver ? '#0E6E66' : undefined,
          // The frame takes over the phone screen's rounding so the corner mask
          // hides under its edge instead of painting black wedges inside the rectangle.
          borderRadius: frameRadius(
            presentation,
            dims?.width,
            screenSize.width,
            screenSize.height,
            FRAME_BORDER
          ),
        }}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        <canvas
          ref={canvasRef}
          className="w-full h-full"
          // No `filter` in the style: the simulation is applied when drawing the
          // frame (see the buffer above). The corner mask drawn alongside stays
          // black as a result — which is fine, since an invisible corner is invisible
          // regardless of what the phone does with colors.
          style={{ touchAction: 'none', cursor: 'crosshair' }}
          onPointerDown={(e) => { e.preventDefault(); sendTouch('down', e); }}
          onPointerMove={(e) => {
            if (e.buttons > 0) { e.preventDefault(); sendTouch('move', e); }
          }}
          onPointerUp={(e) => sendTouch('up', e)}
          onPointerLeave={(e) => {
            if (e.buttons > 0) sendTouch('up', e);
          }}
          onWheel={(e) => {
            e.preventDefault();
            const ws = wsRef.current;
            const canvas = canvasRef.current;
            if (!ws || ws.readyState !== WebSocket.OPEN || !canvas) return;
            const rect = canvas.getBoundingClientRect();
            const x = (e.clientX - rect.left) / rect.width;
            const y = (e.clientY - rect.top) / rect.height;
            // Normalize: deltaY ~100 per tick, scrcpy expects small integers
            const scrollY = -Math.sign(e.deltaY);
            const scrollX = -Math.sign(e.deltaX);
            ws.send(JSON.stringify({
              type: 'scroll',
              x: Math.max(0, Math.min(1, x)),
              y: Math.max(0, Math.min(1, y)),
              scrollX,
              scrollY,
            }));
          }}
        />

        <ScreenOverlay
          presentation={presentation}
          imageWidth={screenSize.width}
          imageHeight={screenSize.height}
        />

        {/* WebView inspector highlight — the matched element's box, in screen
            fractions, drawn over the canvas (the canvas fills the frame, so
            percentages line up 1:1). */}
        {inspectMode && inspectHighlight && (
          <div
            className="pointer-events-none absolute z-10"
            style={{
              left: `${inspectHighlight.left * 100}%`,
              top: `${inspectHighlight.top * 100}%`,
              width: `${inspectHighlight.width * 100}%`,
              height: `${inspectHighlight.height * 100}%`,
              background: 'rgba(14,110,102,0.28)',
              outline: '1.5px solid #0E6E66',
              boxShadow: '0 0 0 1px rgba(255,255,255,0.35)',
            }}
          />
        )}

        {/*
          The overlay shows the real status from the decoder state machine.
          There used to be two hard-coded labels here, and a status computed in eight
          places went nowhere — on a stuck stream the user saw "Waiting for video…"
          with no hint why.
        */}
        {!hasVideo && (
          <div
            className={`absolute inset-0 flex items-center justify-center text-white text-sm px-4 text-center ${
              connected ? 'bg-black/60' : 'bg-black/80'
            }`}
          >
            {t(status)}
          </div>
        )}

        {/* Protected screen (FLAG_SECURE): a compact badge at the top so it doesn't
            cover content that may merely be dark (not protected). `pointer-events-none`
            — touches still reach the phone, since FLAG_SECURE blocks only the image,
            not input. */}
        {protectedScreen && hasVideo && connected && (
          <div className="absolute top-2 left-2 right-2 mx-auto w-fit max-w-[92%] bg-black/80 text-white text-xs px-3 py-2 rounded-lg text-center pointer-events-none">
            <span className="font-medium">🔒 {t('viewer.protected')}</span>
            <span className="block opacity-80 mt-0.5 leading-snug">{t('viewer.protectedHint')}</span>
          </div>
        )}

        {pinchMode && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 bg-black/70 text-white text-xs px-2 py-1 rounded pointer-events-none">
            Pinch mode
          </div>
        )}

        {dragOver && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 text-white pointer-events-none z-10">
            <div className="text-center">
              <div className="text-3xl mb-2">+</div>
              <div className="text-sm font-medium">{t('control.dropApk')}</div>
            </div>
          </div>
        )}

        {installing && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 text-white z-10">
            <div className="text-center">
              <div className="text-sm font-medium animate-pulse">{t('control.installing', { name: installing })}</div>
            </div>
          </div>
        )}
      </div>
      </div>

      <div className="flex items-center gap-3 mt-1 flex-shrink-0">
        <p className="text-xs text-content-faint">
          {t('control.pinchHint', { key: 'Alt' })}
        </p>
        {/*
          The provider sends audio packets (PACKET_AUDIO), but without this button
          audioEnabled had no setter and the whole audio path was dead. AudioContext
          needs a user gesture — a click is one.
        */}
        {!drivenExternally && (
        <button
          type="button"
          onClick={() => setAudioEnabled(!audioEnabled)}
          title={audioEnabled ? t('control.audioToggleOff') : t('control.audioToggleOn')}
          className={`text-xs px-2 py-0.5 rounded border ${
            audioEnabled
              ? 'bg-brand-navy text-white border-brand-navy'
              : 'bg-surface text-content-muted border-border-strong'
          }`}
        >
          {audioEnabled ? t('control.audioOn') : t('control.audioOff')}
        </button>
        )}
      </div>
    </div>
  );
}

/**
 * Whether an image sample is practically black (all channels < 10).
 *
 * We draw the source onto a tiny 12×24 canvas and read it once — cheap. We return
 * false at the first brighter pixel. Used to detect a FLAG_SECURE protected screen,
 * which scrcpy renders as black.
 */
function blackSample(
  source: HTMLCanvasElement,
  ref: { current: HTMLCanvasElement | null }
): boolean {
  if (!source.width || !source.height) return false;
  const p = ref.current ?? (ref.current = document.createElement('canvas'));
  p.width = 12;
  p.height = 24;
  const ctx = p.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(source, 0, 0, 12, 24);
  const data = ctx.getImageData(0, 0, 12, 24).data;
  for (let i = 0; i < data.length; i += 4) {
    if (Math.max(data[i], data[i + 1], data[i + 2]) >= 10) return false;
  }
  return true;
}

/**
 * Extract AVC codec string from SPS NALU in Annex B format.
 * Looks for NAL type 7 (SPS) and reads profile_idc, constraint flags, level_idc.
 * Returns e.g. "avc1.640028" (High Profile, Level 4.0)
 */
function extractCodecString(data: Uint8Array): string {
  // Find SPS NALU (start code + NAL type 7)
  for (let i = 0; i < data.length - 6; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1) {
      const nalType = data[i + 4] & 0x1f;
      if (nalType === 7 && i + 7 < data.length) {
        // SPS: byte after NAL header = profile_idc, then constraint_flags, then level_idc
        const profileIdc = data[i + 5];
        const constraintFlags = data[i + 6];
        const levelIdc = data[i + 7];
        const hex = (n: number) => n.toString(16).padStart(2, '0');
        return `avc1.${hex(profileIdc)}${hex(constraintFlags)}${hex(levelIdc)}`;
      }
    }
  }

  // Fallback — High Profile Level 4.0
  return 'avc1.640028';
}

/**
 * Why there's no decoder — because it's almost never the browser's fault.
 *
 * WebCodecs is available only in a secure context: over HTTPS or via `localhost`. A
 * farm opened from the network over plain `http://host:port` doesn't meet that, and
 * `window.VideoDecoder` DOES NOT EXIST — in every modern browser, regardless of
 * version. Measured on this farm: `http://localhost:28000` gives
 * `secureContext=true` and a decoder, while `http://192.168.1.123:28001` gives
 * `secureContext=false` and nothing. So a "browser doesn't support WebCodecs"
 * message sent people down a blind alley — looking for fault in the phone when the
 * fix is to change the address.
 */
export function decoderUnavailableReason(
  secureContext: boolean = window.isSecureContext
): TranslationKey {
  return secureContext ? 'viewer.noWebCodecs' : 'viewer.needsSecureContext';
}
