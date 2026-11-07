#!/bin/bash
#
# Install the farm on a new machine.
#
# The approach is deliberately as simple as possible: clone the repo, run this
# script. No app images and no artifact registry — the provider has to see the
# phones over USB, so it runs as a host process anyway, and a separate deploy
# path for the server would add work, not remove it.
#
# The script is safe to re-run: it doesn't touch an existing `.env`, doesn't wipe
# the database, and every step can be repeated without harm. That matters more
# than first-run convenience — the install is repeated on every update.
#
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

step() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }
fail() { printf '\033[31m%s\033[0m\n' "$1" >&2; exit 1; }

step "Checking prerequisites"

command -v node >/dev/null || fail "Node missing. Version from .nvmrc: $(cat .nvmrc)"
command -v pnpm >/dev/null || fail "pnpm missing: npm install -g pnpm"
command -v adb  >/dev/null || fail "adb missing (Android platform-tools) — without it the provider won't see the phones"
command -v docker >/dev/null || fail "Docker missing — it runs Postgres and Redis"

REQUIRED="$(cut -d. -f1 < .nvmrc)"
CURRENT="$(node -v | sed 's/^v//' | cut -d. -f1)"
[ "$CURRENT" = "$REQUIRED" ] || echo "  warning: Node $CURRENT, but .nvmrc says $REQUIRED"
echo "  node $(node -v), pnpm $(pnpm -v), adb $(adb version | head -1 | awk '{print $NF}')"

step "Database and Redis"

# We check the PORT, not the container. The goal is "the database responds", not
# "compose manages them" — someone may already run Postgres on the machine, or
# the containers came from another directory, and that's fine. Without this
# distinction a re-install broke on a container-name conflict.
responds() {
  node -e "
    const net = require('net');
    const s = net.connect({ host: '$1', port: $2 }, () => { s.end(); process.exit(0); });
    s.on('error', () => process.exit(1));
    s.setTimeout(1500, () => { s.destroy(); process.exit(1); });
  " 2>/dev/null
}

DB_PORT="$(grep -E '^DATABASE_URL=' .env.example | sed -E 's|.*:([0-9]+)/.*|\1|')"
REDIS_PORT="$(grep -E '^REDIS_URL=' .env.example | sed -E 's|.*:([0-9]+).*|\1|')"
[ -f .env ] && {
  DB_PORT="$(grep -E '^DATABASE_URL=' .env | sed -E 's|.*:([0-9]+)/.*|\1|')"
  REDIS_PORT="$(grep -E '^REDIS_URL=' .env | sed -E 's|.*:([0-9]+).*|\1|')"
}

if responds localhost "$DB_PORT" && responds localhost "$REDIS_PORT"; then
  echo "  Postgres ($DB_PORT) and Redis ($REDIS_PORT) already respond — keeping them"
else
  echo "  starting containers"
  docker compose up -d 2>/dev/null || docker start mdf-postgres mdf-redis >/dev/null 2>&1 ||
    fail "Failed to start Postgres and Redis. Check: docker compose up -d"

  for _ in $(seq 1 30); do
    responds localhost "$DB_PORT" && responds localhost "$REDIS_PORT" && break
    sleep 2
  done
  responds localhost "$DB_PORT" || fail "Postgres didn't come up on port $DB_PORT"
  echo "  done"
fi

step "Configuration"
if [ -f .env ]; then
  echo "  .env already exists — leaving it untouched"
else
  cp .env.example .env
  # We randomize secrets rather than ask for them: a password typed by hand at
  # install time tends to be weak, and this account can't be "partly" fixed later.
  SECRET="$(openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48)"
  PASSWORD="Farma$(openssl rand -hex 10)Adm"
  # `sed -i ''` is macOS syntax; on Linux `sed -i` works.
  sed -i '' "s|^AUTH_SECRET=.*|AUTH_SECRET=$SECRET|" .env 2>/dev/null || sed -i "s|^AUTH_SECRET=.*|AUTH_SECRET=$SECRET|" .env
  sed -i '' "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$PASSWORD|" .env 2>/dev/null || sed -i "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$PASSWORD|" .env
  echo "  created .env with a random secret and admin password"
fi

step "Dependencies and build"
pnpm install --frozen-lockfile
pnpm build

step "Database migrations"
# Migrations only go forward; the dump is the way back (ops/restore-db.sh).
echo "  backup: $(./ops/backup-db.sh before-install)"
pnpm --filter @mdf/server db:migrate

step "Startup"
./ops/farm.sh stop >/dev/null 2>&1 || true
./ops/farm.sh start prod

ADDR="http://localhost:$(grep -E '^PORT=' .env | cut -d= -f2 | tr -d ' ' || echo 28001)"
EMAIL="$(grep -E '^ADMIN_EMAIL=' .env | cut -d= -f2 | tr -d ' ')"

cat <<SUMMARY

Done.

  Address:       $ADDR
  Administrator: $EMAIL
  Password:      in the .env file (ADMIN_PASSWORD) — the app forces a change
                 on first login

  Farm state:    ./ops/farm.sh status
  Logs:          ./ops/farm.sh logs [server|provider]
  Update:        git pull && ./ops/install.sh

The server serves the interface, so a single port is used — no separate service
for the site. After a machine reboot, start it again: ./ops/farm.sh start
SUMMARY
