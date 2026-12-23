# Thin input channel protocol (Fast Input)

A binary protocol between the provider (host, Node) and the agent on the phone
(an add-on in the WebDriverAgent fork). Goal: **the shortest possible path** for
touch - a persistent TCP socket instead of an HTTP request per tap, no JSON and
no waiting for "quiescence".

Transport: **TCP**, a single persistent connection. The host connects through
`go-ios forward <host_port> <phone_port>` (analogous to `adb forward`). The agent
listens on a port on the phone (default **8300**).

## Frame

Each command is one frame:

```
[type: u8][len: u16 BE][payload: len bytes]
```

- `type` - the command kind (see below),
- `len` - payload length in bytes (0-65535),
- floating-point numbers: **float32 big-endian** (IEEE-754),
- coordinates: **in screen points** (not normalized) - mapping from preview
  pixels is done by the host, because only the host knows the video dimensions.
  The agent receives ready-made points.

After executing each input command (TAP/SWIPE/PRESS) the agent sends back a
**1-byte ACK `0x06`** - in the server→client direction, so it is not confused
with the PRESS command (0x06) going client→server. The provider may ignore it
(fire-and-forget mode) or use it for pacing/latency measurement. `INFO` (0x30)
sends back a separate response frame.

## Commands

| type | name | payload | meaning |
|------|-------|---------|-----------|
| 0x01 | TAP | `f32 x, f32 y` | touch down and release at a point |
| 0x05 | SWIPE | `f32 x1, y1, x2, y2, durMs` | drag from x1,y1 to x2,y2 over durMs ms |
| 0x06 | PRESS | `f32 x, y, durMs` | long press at a point for durMs ms |
| 0x10 | TEXT | `u16 len, utf8[len]` | type text (requires keyboard focus) |
| 0x20 | BUTTON | `u8 button` | hardware button: 0=home |
| 0x30 | INFO | - | query size/orientation → response |

### Experimental (to be verified on a device)

For **smooth live finger tracking** (down → many moves → up spread over time,
not a single gesture). Requires a persistent event state
(`beginsPersistentState`/`endsPersistentState`) - works in theory, but needs
empirical confirmation. In reliable mode the host uses `SWIPE` instead.

| type | name | payload | meaning |
|------|-------|---------|-----------|
| 0x02 | DOWN | `u8 finger, f32 x, y` | finger down |
| 0x03 | MOVE | `u8 finger, f32 x, y` | finger moves |
| 0x04 | UP | `u8 finger, f32 x, y` | finger up |

### INFO response (0x30)

The agent sends back the frame:

```
[type=0x30][len=9][f32 width][f32 height][u8 orientation]
```

- `width`/`height` - screen size in points,
- `orientation` - 1=portrait, 2=portrait-upside-down, 3=landscape-left,
  4=landscape-right (per `UIInterfaceOrientation`).

## Design notes

- **Coordinates in points, not normalized** - the host knows the video
  dimensions anyway (CoreMediaIO capture) and does the mapping once; the agent
  stays dumb and fast.
- **Fire-and-forget with ACK** - for live control the provider fires commands
  without waiting (~µs per dispatch), and the ACK byte (0x06) after execution is
  optional: swallowed in fire-and-forget mode, useful for measurement (measured:
  our channel ~7 µs to send vs ~564 ms round-trip for WDA HTTP).
- **One connection per device** - a new connection replaces the previous one
  (the provider holds one). This fits the "one worker per phone" model.
