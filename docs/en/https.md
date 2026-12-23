# The farm over https

**English** · [Polski](../pl/https.md)

Without this, the phone's image will be seen only by the browser on the machine
where the farm runs. From another computer or phone the preview will not start —
and this is not a farm setting, just a rule of browsers.

## Why

The preview decodes the image in the browser (WebCodecs). This mechanism is
available **only in a secure context**: over https or over `localhost`.
Measured:

```
http://localhost:28000        secureContext=true    VideoDecoder=true
http://192.168.1.123:28001    secureContext=false   VideoDecoder=false
```

For the same reason, over plain http the clipboard does not work — copying the
`adb connect` command and the API tokens.

We issue the certificate **for the IP address**, not for a name. Thanks to this
no domain, DNS entry or network-administrator approval is needed. The price is
that the address has to be fixed: after the IP changes the certificate will no
longer match.

## On the machine with the farm — once

```bash
./ops/cert.sh 192.0.2.10        # the address at which the farm is visible on the network
```

The script creates its own certificate authority (`var/tls/ca.crt`, valid 10
years) and a farm certificate (`var/tls/farm.crt`, valid 825 days — the most
Apple devices accept). The authority persists between invocations: once
installed on the phones it keeps working when the farm certificate has to be
reissued.

To `.env`:

```bash
TLS_CERT=/full/path/mobiledevicefarm/var/tls/farm.crt
TLS_KEY=/full/path/mobiledevicefarm/var/tls/farm.key
```

And reload the farm:

```bash
./ops/install.sh          # prod mode only: rebuilds the program
./ops/farm.sh restart
```

In `prod` mode the farm runs the BUILT program, so merely uploading the code
changes nothing — it has to be rebuilt. `restart` with no arguments also reloads
the supervisor, which matters after every change to `ops/farm.sh`.

From this moment on:

- the interface and API run at `https://192.0.2.10:28001`,
- the phones' image goes over `wss://` on the same ports as before — the
  provider recognizes this itself from the presence of the certificate and
  announces the address to browsers accordingly.

In the provider's log on startup there is then the line
`Stream address advertised to browsers  streams: "wss (encrypted)"`.
If it says `ws (unencrypted)`, the certificate did not reach the provider.

## What you send a new person

One address — the certificate page, which runs over plain http alongside the
farm:

```
http://192.0.2.10:28099
```

There is a button to download the certificate, steps for each system and a link
to the farm. Whoever already has the certificate will be redirected straight to
the farm from any other address and will not even see this page.

This page has to run over http, because someone without the certificate cannot
open anything over https — and the certificate is precisely on the farm. It
comes up together with TLS and turns itself off when the farm runs over http.

## On each device — once

The file `var/tls/ca.crt` has to be installed on the devices from which someone
will use the farm. This is a one-time operation per device, permanent.

- **macOS** — double-click the file, in Keychain Access set "Always Trust".
- **Windows** — double-click, "Install Certificate" → "Trusted Root Certification
  Authorities".
- **Android** — Settings → Security → Encryption & credentials → Install a
  certificate → CA certificate. The phone will show a warning; this is normal
  with your own authority.
- **iPhone** — the file installs as a profile, and then SEPARATELY it has to be
  enabled: Settings → General → About → Certificate Trust Settings. Without this
  second step it will not work, and the system will not remind you about it.
- **Firefox** — has its own certificate store and does not look at the system
  one. Settings → Privacy & Security → Certificates → View Certificates →
  Authorities → Import.

## Verification

First on the machine with the farm — this separates a configuration error from a
network error:

```bash
curl -sk https://localhost:28001/healthz    # should respond
curl -s  http://localhost:28001/healthz     # should NOT respond
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:28099/   # 200
curl -s http://localhost:28099/ca.crt | openssl x509 -noout -subject
```

Swapping the roles of http and https is the only proof needed that the
certificate was loaded. If `http` still responds, the farm is running the old
way — check that the paths in `.env` are FULL and that the services were actually
reloaded.

Only then from the phone: `https://192.0.2.10:28001`, any device. The image
should appear with no additional settings in the browser. If it works over
`localhost` but not from the phone — what remains is the firewall on the machine
with the farm.

- If the browser warns about the certificate — the root certificate is not
  installed or on the iPhone the second step is missing.
- If the page works but the preview complains about a secure connection — the
  page is served over http; check that the address starts with `https`.
- If the preview hangs on "waiting for a frame" — the page is over https but the
  stream is not. Check the streams line in the provider's log.
- **If the connection breaks every few dozen seconds** — the interface loses
  connectivity, phones disappear from the list, requests come back with
  `ERR_CONNECTION_REFUSED` — that is the supervisor restarting the server
  because it asks after its health over the wrong protocol. It happens when the
  supervisor runs on old code: it is a long-running bash process and will not
  reload changes in `ops/farm.sh` on its own. Stop it and start it anew:

  ```bash
  ./ops/farm.sh stop && ./ops/farm.sh start
  tail ~/Library/Logs/mdf/nadzorca.log
  ```

  The log should not accumulate lines "service server not responding —
  bringing it up", and the uptime in `./ops/farm.sh status` should grow.

## A variant with a domain, should there ever be one

With a domain name and access to its DNS, you can take a certificate from Let's
Encrypt (via the DNS-01 method, so the farm need not be visible from the
internet) and put a reverse proxy in front of the farm. Then nobody installs
anything on their own machine. The provider can then supply the stream address
through the proxy — `EXTERNAL_STREAM_BASE` serves this, e.g.
`wss://farma.firma.pl/stream`; the phone's port number is appended at the end as
the path by which the proxy recognizes where to route.
