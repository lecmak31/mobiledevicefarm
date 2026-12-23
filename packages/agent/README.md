# MDF Agent

An adb connection watchdog that runs **on the phone**. It exists for the one
case where the computer is helpless: when adb stops working, the host has no
way to send a repair command.

## How it works

Every minute the farm touches a file on the phone - over the very channel in question:

```
/sdcard/Android/data/dev.mdf.agent/files/heartbeat
```

The agent looks only at the modification time. No change for five minutes means
"adb is not working", whatever the cause. It then toggles `ADB_ENABLED`
(0 → pause → 1), which restarts `adbd` and forces USB re-enumeration.

Checking the USB state instead of a file would not work: from inside Android you can
at most see that USB is configured with the adb function, and a hung transport
then looks exactly like a healthy one.

## Why an app and not a script over adb

Verified live: a process detached with `setsid` **does not survive** an `adbd`
restart. A script would turn debugging off and have no way to turn it back on -
the phone would need manual tapping in Settings. The app process is not a
child of `adbd`, so it finishes the job.

On top of that there is a safety net: an alarm set **before** the shutdown
turns debugging back on after 20 s, even if the agent process died in the meantime.

## Building and installing

```bash
./build.sh                      # requires Android SDK (build-tools + platform)

adb -s <serial> install -r build/mdf-agent.apk
adb -s <serial> shell pm grant dev.mdf.agent android.permission.WRITE_SECURE_SETTINGS
adb -s <serial> shell am start -n dev.mdf.agent/.StatusActivity
```

The `WRITE_SECURE_SETTINGS` permission is granted **once**, over adb - that is,
while the connection still works. Without it the agent will start, but it will
have no means to repair anything, and it says so plainly in its notification.

The build does not use Gradle: the app has four classes and zero dependencies, so
we call `aapt2`, `javac`, `d8`, `zipalign` and `apksigner` directly. The signing key
is created once and kept in `mdf-agent.keystore` - a new one would mean
uninstalling the agent from every phone.

## Verified live

```
19:03:19  agent:  Cisza 449 s — restartuję adbd
17:03:19  farma:  device → offline → removed
19:03:22  agent:  Debugowanie włączone z powrotem
17:03:22  farma:  offline → authorizing → device
19:03:54  agent:  Siatka bezpieczeństwa: debugowanie włączone
```

Downtime: three seconds, with no human involvement and no help from the computer.
