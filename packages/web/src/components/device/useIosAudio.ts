import { useEffect, useState } from 'react';
import { deviceApi } from '../../lib/api.js';
import { withPageHost } from '../../lib/stream-host.js';
import { planAudioPlayback } from './audio-schedule.js';

/**
 * iOS phone audio on the laptop speakers (VoiceOver, media) — the counterpart to
 * Android TalkBack audio. The provider sends raw PCM over WS in Android's framing
 * (`[type u8][pts u64be][payload]`, type=PACKET_AUDIO), preceded by a single JSON
 * message `{type:'audioFormat',...}`. iOS is PCM (not Opus), so we do int16→Float32
 * → AudioBuffer ourselves and schedule playback with the same scheduler as Android
 * (it drops the backlog so the reader doesn't lag by whole sentences).
 *
 * The ticket comes from `streamTicket` (same as the preview) — the response also
 * carries `audioStreamUrl`; no URL = a device without audio. We create the
 * AudioContext after a gesture (clicking the toggle activates the page), so
 * autoplay doesn't block.
 */

const PACKET_AUDIO = 3;
const WS_HEADER_SIZE = 9;

export type IosAudioStatus = 'off' | 'connecting' | 'playing' | 'unavailable' | 'error';

interface AudioFormat { sampleRate: number; channels: number; bits: number; float: boolean }

/** Interleaved PCM → Float32 channels (int16 ÷32768 or raw float32). */
function deinterleave(buffer: ArrayBuffer, fmt: AudioFormat): { channels: Float32Array<ArrayBuffer>[]; frames: number } {
  // payload starts at offset 9 (odd) — Int16Array needs an even offset, so we
  // copy into a fresh, aligned buffer.
  const aligned = new Uint8Array(new Uint8Array(buffer, WS_HEADER_SIZE));
  const ch = fmt.channels;
  const samples = fmt.float ? new Float32Array(aligned.buffer) : new Int16Array(aligned.buffer);
  const frames = Math.floor(samples.length / ch);
  const channels: Float32Array<ArrayBuffer>[] = [];
  for (let c = 0; c < ch; c++) channels.push(new Float32Array(frames));
  const scale = fmt.float ? 1 : 1 / 32768;
  for (let f = 0; f < frames; f++) {
    const base = f * ch;
    for (let c = 0; c < ch; c++) channels[c][f] = (samples[base + c] as number) * scale;
  }
  return { channels, frames };
}

export function useIosAudio(serial: string | undefined, enabled: boolean): IosAudioStatus {
  const [status, setStatus] = useState<IosAudioStatus>('off');

  useEffect(() => {
    if (!enabled || !serial) { setStatus('off'); return; }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let ctx: AudioContext | null = null;
    let format: AudioFormat | null = null;
    let nextAudioTime = 0;
    let announcedPlaying = false;
    const scheduled = new Set<AudioBufferSourceNode>();

    const stopScheduled = () => {
      for (const s of scheduled) { try { s.stop(); } catch { /* already stopped */ } }
      scheduled.clear();
    };

    function onBinary(buffer: ArrayBuffer): void {
      if (!ctx || !format || buffer.byteLength <= WS_HEADER_SIZE) return;
      if (new DataView(buffer).getUint8(0) !== PACKET_AUDIO) return;
      const { channels, frames } = deinterleave(buffer, format);
      if (frames === 0) return;
      const audioBuffer = ctx.createBuffer(format.channels, frames, format.sampleRate);
      for (let c = 0; c < format.channels; c++) audioBuffer.copyToChannel(channels[c], c);
      const plan = planAudioPlayback(ctx.currentTime, nextAudioTime, audioBuffer.duration);
      if (plan.dropBacklog) stopScheduled();
      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(ctx.destination);
      src.onended = () => scheduled.delete(src);
      src.start(plan.playAt);
      scheduled.add(src);
      nextAudioTime = plan.nextTime;
      if (!announcedPlaying) { announcedPlaying = true; setStatus('playing'); }
    }

    async function start(): Promise<void> {
      setStatus('connecting');
      let ticket: string;
      let audioStreamUrl: string | null;
      try {
        ({ ticket, audioStreamUrl } = await deviceApi.streamTicket(serial!));
      } catch {
        if (!cancelled) setStatus('error');
        return;
      }
      if (cancelled) return;
      if (!audioStreamUrl) { setStatus('unavailable'); return; }

      try { ctx = new AudioContext({ sampleRate: 48000 }); }
      catch { ctx = new AudioContext(); }
      try { if (ctx.state === 'suspended') await ctx.resume(); } catch { /* best-effort */ }
      if (cancelled) return;

      const url = new URL(withPageHost(audioStreamUrl));
      url.searchParams.set('ticket', ticket);
      ws = new WebSocket(url.toString());
      ws.binaryType = 'arraybuffer';
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'audioFormat') format = msg as AudioFormat;
            else if (msg.type === 'audioError' && !cancelled) setStatus('error');
          } catch { /* ignore bad JSON */ }
          return;
        }
        onBinary(ev.data as ArrayBuffer);
      };
      ws.onerror = () => { if (!cancelled) setStatus('error'); };
      ws.onclose = () => { if (!cancelled) setStatus('error'); };
    }

    void start();

    return () => {
      cancelled = true;
      if (ws) { ws.onmessage = null; ws.onerror = null; ws.onclose = null; try { ws.close(); } catch { /* ignore */ } }
      stopScheduled();
      if (ctx) { void ctx.close().catch(() => undefined); }
    };
  }, [serial, enabled]);

  return status;
}
