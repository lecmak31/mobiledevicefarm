#!/bin/bash
#
# TLS certificate for the farm — own CA plus a certificate for this machine's address.
#
# Why: the browser exposes WebCodecs (i.e. decoding the phone's video) only in a
# secure context — over https or via `localhost`. A farm opened over plain http
# from the network won't show video on any device but the machine itself. That's
# a browser rule, not a farm setting.
#
# We issue the certificate for the IP ADDRESS, not a hostname: no domain, no DNS
# entry and nobody's consent required. The price is that the address must be
# fixed — once the IP changes the certificate stops matching and must be reissued.
#
# Anyone using the farm installs `ca.crt` once on their device; the farm serves
# it along with instructions.
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$REPO/var/tls"

ADDR="${1:-}"
if [ -z "$ADDR" ]; then
  echo "Usage: ops/cert.sh <farm-ip-address>" >&2
  echo "e.g.:  ops/cert.sh 192.0.2.10" >&2
  exit 1
fi

if ! [[ "$ADDR" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "That doesn't look like an IP address: $ADDR" >&2
  exit 1
fi

mkdir -p "$DIR"
cd "$DIR"

# The CA persists across runs: once installed on the phones it must keep working
# when the farm certificate has to be reissued.
if [ -f ca.key ] && [ -f ca.crt ]; then
  echo "certificate authority: already exists, keeping it"
else
  openssl genrsa -out ca.key 4096 2>/dev/null
  openssl req -x509 -new -nodes -key ca.key -sha256 -days 3650 -out ca.crt \
    -subj "/CN=MobileDeviceFarm Local CA/O=MobileDeviceFarm" 2>/dev/null
  echo "certificate authority: created (valid 10 years)"
fi

# 825 days is the longest validity Apple devices accept — a longer certificate
# is rejected on an iPhone even with a trusted CA.
cat > farm.cnf <<CNF
[req]
distinguished_name = dn
req_extensions = v3
prompt = no

[dn]
CN = MobileDeviceFarm $ADDR

[v3]
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:$ADDR, IP:127.0.0.1, DNS:localhost
CNF

openssl genrsa -out farm.key 2048 2>/dev/null
openssl req -new -key farm.key -out farm.csr -config farm.cnf 2>/dev/null
openssl x509 -req -in farm.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -out farm.crt -days 825 -sha256 -extfile farm.cnf -extensions v3 2>/dev/null
rm -f farm.csr farm.cnf ca.srl

chmod 600 ca.key farm.key

echo "farm certificate:   $DIR/farm.crt (for $ADDR, valid 825 days)"
echo
echo "Add to .env:"
echo "  TLS_CERT=$DIR/farm.crt"
echo "  TLS_KEY=$DIR/farm.key"
echo
echo "Then: ./ops/farm.sh restart"
