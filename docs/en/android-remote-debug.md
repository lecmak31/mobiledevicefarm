# Remote debugging an Android phone (adb + Android Studio)

**English** · [Polski](../pl/android-remote-debug.md)

A dev on their own laptop connects over the network to a farm phone and works as
if local: `adb install` of a debug build, `adb logcat`, `adb shell`, `adb forward`,
and **attaching the debugger from Android Studio / IntelliJ** (JDWP). Underneath is
a TCP↔USB bridge (adbkit `createTcpUsbBridge`) — a "dumb" adb-protocol proxy, so it
carries everything adbd understands, without special per-feature code.

## How to connect
1. **Register your adb key** — paste the contents of `~/.android/adbkey.pub`
   (Windows: `%USERPROFILE%\.android\adbkey.pub`, macOS/Linux: `~/.android/`)
   in your account settings (`POST /user/adb-keys`). The file is created after the
   adb server first starts (`adb devices`). **Android Studio uses the same key**
   as the CLI — one registration is enough. After regenerating the key, paste it again.
2. **Take over the phone** (a session) and enable remote debug — the UI or
   `POST /devices/:serial/remote-debug/enable`. You get a ready
   `adb connect <host>:<port>`.
3. `adb connect <host>:<port>` → the phone appears in `adb devices` and in Android
   Studio (Run/Debug → pick the device, "Attach debugger to Android process").

## What works and what doesn't
Works: `adb shell`, `adb logcat`, `adb install` (debug build), Run/Debug from AS,
**attaching the debugger (JDWP)**, native debugging (lldb/gdbserver), `adb forward`
(Flutter VM, local device services).

**`adb reverse` does NOT work** — and it can't be fixed in the bridge. adbd opens
reverse connections to *its own* transport, i.e. to the **provider's** localhost, not
your laptop; the command returns `OKAY`, but the traffic never reaches you.
It affects Metro/React Native (`adb reverse tcp:8081`) and local backends on the
laptop. Workaround: if you're on the same network as the phone, point the service
at the laptop's LAN address instead of `reverse`.

## Network requirements
The bridge is **raw adb over TCP** — **the TLS reverse proxy from `docs/en/https.md`
does NOT carry it**. You need direct L4 (TCP) access to the provider on the port
from the `adb connect` command (by default a range from 28100). Behind NAT/VPN, set
`EXTERNAL_HOST` on the provider to an address actually reachable from your network.

## Keeping the session and cleanup
- **An open `adb` connection counts as work** — a debug session paused at a
  breakpoint (silence on adb) won't be killed by the idle limit. There is, however,
  a hard limit (`REMOTE_DEBUG_MAX_HOLD_MS`, 8 h by default) on a forgotten
  `adb connect`, after which the phone returns to the pool.
- **When the phone is released, the farm cleans up** — it uninstalls apps outside
  the snapshot from the moment of takeover, including **your debug build**, and does
  a `force-stop`. This is expected between testers; remember that releasing = losing
  the installed build.

## Diagnostics
`GET /devices/:serial/remote-debug/status` shows `port`, the number of open
connections, `lastConnectionAt`/`lastRemote`, and the number of allowed keys —
it lets you tell "the firewall is blocking" (0 connections despite attempts) from
"wrong key" (rejections visible in the provider log). One phone = one account
holding the session; two laptops on the same account can connect in parallel,
someone else's key during your session — no.
