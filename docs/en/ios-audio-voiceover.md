# iPhone audio on the preview (VoiceOver on the laptop speakers)

**English** · [Polski](../pl/ios-audio-voiceover.md)

The audio equivalent of Android's TalkBack: you turn on VoiceOver on the phone
and hear it in the browser. We pull the phone's audio over USB natively via
CoreMediaIO (the QuickTime protocol), because `go-ios` can't do it.

## Architecture (4 links, modeled on Android audio)

```
iPhone ──USB──▶ native helper (CoreMediaIO) ──PCM/stdout──▶ provider-ios
                                                                  │
                                            audio.ts (20 ms framing, PTS)
                                                                  │
                                            audio-ws.ts (WS, ticket, broadcast)
                                                                  │
   browser ◀── wss [type=3][pts u64be][PCM] ◀───────────────────┘
   (int16→Float32 → AudioBuffer → planAudioPlayback)
```

- **On-the-wire frame format = IDENTICAL to Android** (`packages/provider/src/android/scrcpy-stream-parser.ts`):
  `[type u8][pts u64be µs][payload]`, `WS_HEADER_SIZE=9`, `PACKET_AUDIO=3`.
  The only difference is in the payload: Android = Opus, **iOS = raw PCM** (48 kHz, 2 ch.,
  16-bit int). We declare the format in the first WS message as JSON
  `{type:'audioFormat',sampleRate,channels,bits,float}`, because the browser has to do
  int16→Float32 without WebCodecs (PCM→Web Audio works even without HTTPS).
- **Ticket**: the same one-time ticket as the Android stream (`mdf:stream-ticket:<t>` →
  serial, atomic GETDEL via `POST /devices/:serial/stream-ticket`). iOS MJPEG
  doesn't use a ticket, so there's no collision — **no new server route needed**.

## Why PCM, not Opus (Option B)
CoreMediaIO hands us ready PCM. Transcoding to Opus would let us reuse the
Android decoder in the web directly, but it adds an encoder + latency. PCM is
simpler, lowest latency, and works in any context (Web Audio doesn't require a
secure context). Bandwidth ~192 kB/s per listened-to phone — negligible on a
LAN; if needed, a downmix to mono turns that into ~96 kB/s (TODO, speech is mono
anyway).

## Native helper
See `packages/provider-ios/native/ios-audio-capture/README.md` — that's where the
**three CMIO conditions discovered on the hardware** are (two flags, a spinning
runloop, the phone unlocked), the output format and the stdout contract. macOS 26
**works**, contrary to the earlier assumption that "CoreMediaIO is broken".

### Gotcha: `list` poisons `capture`
A separate short-lived `list` process DEREGISTERS the DAL device on exit
(refcount→0); the next `capture` has to wait for full re-registration (>4 s) and
starts with an empty stream. That's why `audio.ts` **doesn't call `list` on the
hot path** — with a single phone, `capture` without a uniqueID grabs the only
device by itself. `list` is an offline tool for reading the uniqueID for the
`IOS_AUDIO_UNIQUE_IDS` map (multiple phones).

## Configuration (provider-ios)
| Env | Default | Role |
|-----|---------|------|
| `IOS_AUDIO_ENABLED` | `true` | audio kill-switch |
| `IOS_AUDIO_WS_PORT` | `27906` | single audio WS port (udid in the path) |
| `IOS_AUDIO_UNIQUE_IDS` | — | `udid:uniqueID,...` with multiple phones |
| `EXTERNAL_HOST` | `IOS_API_HOST`/127.0.0.1 | host in the stream URL (remote access) |
| `TLS_CERT`/`TLS_KEY` | — | wss (the same files as Android, `docs/en/https.md`) |

## Stage status
- **Stage 1 — native helper** ✅ done and verified on hardware
  (`list` + `capture`; JSON header + PCM; VoiceOver peak 0.82 in a spike).
  ARC bug fixed: `setSampleBufferDelegate` holds the delegate weakly → strong
  reference + `withExtendedLifetime`.
- **Stage 2 — provider-ios** ✅ done and verified locally
  (`audio.ts` + `audio-ws.ts`; WS on 27906; ticket from Redis; 512 frames/10 s,
  each type=3, 3840 B=20 ms, PTS 0/20000/40000 µs). `audioStreamUrl`
  published in the device state.
- **Stage 3 — server (carrying `audioStreamUrl` through)** ✅ done — LIGHTER than
  planned: no migration and no column. `audioStreamUrl` kept in memory
  (`audioUrlBySerial` in `device-subscriber`, like `providerBaseBySerial`) and returned
  from the reused `POST /devices/:serial/stream-ticket` route (`{ticket, streamUrl, audioStreamUrl}`).
- **Stage 4 — web (PCM consumer + toggle)** ✅ done:
  the `useIosAudio` hook (ticket → WS → demux `[type=3]` → int16→Float32 ÷32768 →
  `AudioBuffer` → `planAudioPlayback`), the "Audio on this laptop" toggle
  in `IosAccessibility`, PL/EN i18n. Updated the stale `ios.voiceOverAudio`.
- **Stage 5 — cleanup** ✅ by design (no extra code): release = closing the
  WS → reference count → helper `SIGTERM`; provider shutdown/orphaning → broken
  stdout pipe → the helper dies on `SIGPIPE` on the next PCM write.
  `stopAudio(udid)` exported in case of an explicit release hook.

## Structural blocker (not for audio, but it affects the iOS farm)
The Apple Developer account limit (free = 100 iPhones/year, 7-day signing) blocks
scaling WDA installation onto new phones — a separate topic (paid/enterprise
account).
