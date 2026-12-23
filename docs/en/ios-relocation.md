# iOS provider on a dedicated Mac

**English** · [Polski](../pl/ios-relocation.md)

iOS support is run by a separate provider (`packages/provider-ios`) on macOS —
Android works independently and without it. This document describes what iOS
support comprises and how to run the provider on a Mac with connected devices.

## Scope

- `packages/provider-ios`: device discovery, Redis, HTTP API, the WDA lifecycle,
  MJPEG preview, recording, and the action log.
- `packages/ios-agent`: the FastInput add-on for WebDriverAgent and host tools.
- Server: `/api/v1/ios`, platform registration and routing artifacts to the
  right provider.
- Interface: a separate iOS screen (apps, tools, sessions).
- Supervisor: the `provider-ios` service, selected via `MDF_SERVICES`.

## Configuration

Signing WDA requires an **Apple Developer Team ID**. Set it in an untracked `.env`:

```dotenv
WDA_TEAM=ABCDE12345
```

`ABCDE12345` is a placeholder — enter your 10-character Team ID (you can read it,
e.g., from the `OU` field of a local Apple Development certificate). An explicitly
empty `WDA_TEAM` value disables WDA auto-installation.

## Running on a Mac with devices

Required: Xcode, go-ios, iproxy, and a fork of WebDriverAgent with the FastInput
add-on. Recording requires ffmpeg. The default WDA directory is `~/WebDriverAgent`;
if the project lives elsewhere, set `WDA_PROJECT` to the full path to
`WebDriverAgent.xcodeproj` in the local `.env`. The pnpm build and tests neither
build nor sign the Objective-C add-on.

```bash
packages/ios-agent/scripts/apply-to-wda.sh /path/WebDriverAgent
pnpm --filter @mdf/provider-ios build
pnpm --filter @mdf/web build
MDF_SERVICES="server provider provider-ios" ./ops/farm.sh restart
```

The server and `provider-ios` must run on the same machine: the provider's API has
no login of its own, so since v0.5.3 it only answers connections from localhost
(from the network, only the MJPEG preview with a one-time ticket gets through). A
provider on a separate machine would require a shared token — not supported today.
Configuration details:
[`packages/provider-ios/README.md`](../../packages/provider-ios/README.md). Tests on
a physical iPhone/iPad require separate verification after preparing WDA.
