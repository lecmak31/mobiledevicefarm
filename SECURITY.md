# Security policy

**English** · [Polski](SECURITY.pl.md)

## Reporting a vulnerability

If you find a vulnerability, report it **privately** — don't open a public issue
describing an exploit. Use GitHub's private security reporting ("Report a
vulnerability" in the **Security** tab) or write to the project maintainer. I'll
respond within a reasonable time and agree on a fix before the details become
public.

## Deployment assumption

MobileDeviceFarm is meant to run on a **trusted network (LAN/VPN)**, not on the
public internet. Under that assumption, pay attention to:

- **`AUTH_SECRET`** — set a long, random secret (`ops/install.sh` does this itself
  on first start); in production the server refuses to start with the default
  value. Changing the secret invalidates all sessions.
- **TLS** — run behind HTTPS and set `COOKIE_SECURE=true` (see
  [docs/en/https.md](docs/en/https.md)). Without it the session cookie may travel
  over http.
- **Accounts and roles** — close open sign-up once the team has its accounts
  (Settings → Accounts). An account gives ADB access to the phones, so it's real
  power.
- **Sensitive data in artifacts** — the SMS/OTP reader and the action log are
  **disabled** by default; when enabling them, know what they record (message
  contents, typed text — the action log can redact password fields).
- **Provider APIs** (28003 Android, 27905 iOS) have no login of their own — the
  server checks access. Since v0.5.3 they answer only to localhost; from the
  network only the phones' stream ports are reachable: the image stream and the
  full Chrome DevTools socket, each behind its own one-time ticket that the
  server issues only to whoever holds the phone (the DevTools frontend files
  served there are public Chrome builds).
  Up to v0.5.2 anyone on the network could run a command on a phone through them.

## Supported versions

The farm has one version number for the whole system. Only the latest version is
supported: security fixes go into it (on the main branch), and older versions
need to be updated.
