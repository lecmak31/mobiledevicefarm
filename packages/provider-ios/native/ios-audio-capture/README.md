# ios-audio-capture

A native helper (macOS/Swift) that captures the **audio of a connected iPhone**
via CoreMediaIO and streams raw PCM to stdout. Used by `@mdf/provider-ios`
to let you hear VoiceOver in the preview (the counterpart of TalkBack audio on Android).

## Why this approach
iPhone audio over USB comes out only via the QuickTime protocol - the same one
QuickTime Player sees (a **muxed** device = video+audio). `go-ios` cannot do
this. Apple's native capture works on macOS 26, **contrary to an earlier
assumption**, but with three conditions discovered on real hardware:

1. **Two CMIO flags**: `AllowScreenCaptureDevices` **and**
   `AllowWirelessScreenCaptureDevices` (despite USB). The first one alone is not enough -
   this was the missing piece that led to CMIO being considered "dead on macOS 26".
2. **A spinning runloop** - the DAL device registers asynchronously;
   enumeration in a `Thread.sleep` loop will never see it.
3. **The phone unlocked** - the same condition as for WDA (→ `Auto-Lock=Never`).

Output format measured on hardware: **LPCM 48 kHz, 2 ch., 16-bit int** (interleaved).

## Build
```bash
packages/provider-ios/native/ios-audio-capture/build.sh
# → IosAudioCapture.app  (binary in Contents/MacOS/IosAudioCapture)
```
An `.app` with an `Info.plist` is required for TCC permissions (camera+microphone). Ad-hoc
signing for dev; for production, sign with the `WDA_TEAM` certificate (build.sh will use it
when the variable is set).

## Usage
```bash
# list muxed devices (for udid ↔ uniqueID mapping on the provider side)
IosAudioCapture.app/Contents/MacOS/IosAudioCapture list
# → [{"uniqueID":"…","name":"iPhone","modelID":"…","manufacturer":"…"}]

# PCM stream to stdout (until SIGTERM):
IosAudioCapture.app/Contents/MacOS/IosAudioCapture capture [uniqueID]
# stdout: line 1 = JSON header {"sampleRate":48000,"channels":2,"bits":16,"float":false}
#         then = raw PCM (int16 LE, interleaved)
# stderr: logs
```

## Contract for the provider (Stage 2)
The provider spawns `… capture <uniqueID>` and reads stdout: **the first line** = the
format header, **the rest** = continuous PCM. The provider frames it (~20 ms), converts
int16→Float32 on the browser side, and broadcasts it over `wss` as `PACKET_AUDIO`.
One helper per phone, managed like `iproxy`/WDA (spawn/kill, restart).

## To be finished
- **udid ↔ uniqueID mapping**: the `uniqueID` of the muxed device is not equal to the
  phone's UDID. With >1 iPhone the provider has to map them (see `list`). If CMIO does not
  expose the UDID, we map by connection order/correlation.
- Optionally: downmix to mono (speech) for lower bandwidth.
