# iOS sessions and cleanup

**English** · [Polski](../pl/ios-sessions.md)

A normal entry into the iOS screen takes a free device or reuses the same
person's active session, preserving its original app snapshot. Parallel requests
don't create a second session. Someone else's session causes `409 code: in_use`,
including for an administrator; the administrator can explicitly release it from
the device list.

`POST /api/v1/ios/:serial/release` requires JSON `{ "sessionId": "<UUID>" }`.
It releases only the indicated active session belonging to the user. A repeated
request or a request with an old identifier doesn't clean the phone again and
doesn't close a newer session. After an update, refresh any previously open iOS
screens so they use the new release contract.

The frontend defers starting the takeover to the next turn, so that the trial
unmount in React StrictMode doesn't occupy the phone. Leaving during a takeover
request waits for its result and releases the session it received. The other-user
message appears only on `in_use`; connection, server, and login failures have
separate messages. After a transient error you can retry entry.

## Cleanup rules

Manual release, administrative release, idle expiry, and termination by the
reservation schedule all use the shared iOS cleanup path. First, screen recording
and the action log end. WDA stays on the phone.

- `DEVICE_CLEANUP_ENABLED=false` disables app cleanup.
- Only apps added relative to the valid snapshot from the start of the session are removed.
- `cleanup.keepInstalled` protects the specified exact bundle IDs on iOS and
  Android packages. It doesn't change or clear the list saved in settings.
- `cleanup.keepRunning` remains a separate exception from closing Android apps.
  An entry on this list alone does not protect against uninstallation. iOS does
  not add any app closing or launching based on it.
- A missing valid snapshot, an error fetching the current list, or an error
  reading the exceptions causes uninstallation to be skipped, without blocking the
  device release.
- The provider refuses to remove the configured `WDA_BUNDLE` and
  `WDA_TESTRUNNER_BUNDLE` and runners ending in `.xctrunner`. The protection also
  applies when the uninstall route is called manually.

iOS session serialization locks the device for the duration of cleanup too: a new
user doesn't start a session while the previous one's apps are being removed. The
`NO KEY UPDATE` lock allows concurrently writing an artifact with a foreign key
pointing at this device.

## Local check

In a running `pnpm dev`, refresh the browser, then:

1. Enter an iPhone, release it, and enter again — WDA should remain installed, and
   the session should start without a false conflict.
2. Add the test app's bundle ID to "Apps not to uninstall" in settings. Install it
   during a session and release the phone — the app should remain. Another app
   added during the session is subject to the usual cleanup.
3. From a second account, try to enter an occupied phone — the other-user message
   should appear, and its session should remain active.

Automated tests use a separate `_test` database and provider stubs; they don't
install or remove apps from physical phones.
