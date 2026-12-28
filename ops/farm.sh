#!/bin/bash
#
# Supervisor for the farm services.
#
# Why this exists: the provider can die on a single phone's error and drag all
# the others down with it, and `tsx watch` does NOT fix that - the file watcher
# stays alive, so from the outside the process looks healthy while the farm is
# down. This really happened: the provider was down for hours before anyone
# noticed, and the server ran half a day on stale code because nobody checked
# whether it still responded.
#
# The supervisor asks `/healthz`, not whether the process exists. Deliberately
# stricter: a process that's alive but hung, or listening without serving, looks
# fine to `ps` while the farm gets nothing out of it.
#
# Postgres and Redis run in Docker with their own restart policy - left alone.
#
# Why not launchd: the repo lives in ~/Documents, and macOS (TCC) won't let
# launchd agents run from there - the process gets "Operation not permitted"
# before it even starts (verified, exit code 126). A supervisor launched from
# the terminal inherits its permissions and works right away. The price: after a
# machine reboot you have to run `farm.sh start` once.
#
set -euo pipefail

# Physical path (-P): when started through the `current` release link, a running
# supervisor stays pinned to its own release; ops/deploy.sh restarts it from the new one.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# Overridable only so the release scripts can be exercised in a sandbox.
STATE="${MDF_STATE_DIR:-$HOME/Library/Application Support/mdf}"
LOGS="${MDF_LOGS_DIR:-$HOME/Library/Logs/mdf}"
# Run mode remembered across invocations - `status` and `restart` need to know
# what's actually running.
MODE_FILE="$STATE/tryb"
MODE="$(cat "$MODE_FILE" 2>/dev/null || echo dev)"
# Service list remembered the same way. It used to live only in MDF_SERVICES, so a
# restart run without it silently dropped provider-ios (it kept running old code).
SERVICES_FILE="$STATE/uslugi"

# In production the server serves the interface, so there is no `web` service -
# one less thing to start and watch over.
# This machine's service list: MDF_SERVICES (also saved for later runs), else the
# saved list, else the mode default. On a Mac with iPhones, once:
#   MDF_SERVICES="server provider provider-ios" ./ops/farm.sh start prod
mkdir -p "$STATE" "$LOGS"
resolve_services() {
  if [ -n "${MDF_SERVICES:-}" ]; then
    # shellcheck disable=SC2206
    SERVICES=(${MDF_SERVICES})
    echo "${MDF_SERVICES}" > "$SERVICES_FILE"
  elif [ -s "$SERVICES_FILE" ]; then
    # shellcheck disable=SC2207
    SERVICES=($(cat "$SERVICES_FILE"))
  elif [ "$MODE" = "prod" ]; then
    SERVICES=(server provider)
  else
    SERVICES=(server provider web)
  fi
}
resolve_services

# How long to wait before treating a freshly started service as unhealthy. The
# server takes a few seconds to come up (migrations, DB connection) - without a
# grace period the supervisor would kill it mid-startup and loop on restarts.
GRACE=45
INTERVAL=10

# `mkdir -p` up front: the mode file lives next to the supervisor's other state.
mkdir -p "$(dirname "$MODE_FILE")"

service_dir() {
  case "$1" in
    server)       echo "$REPO/packages/server" ;;
    provider)     echo "$REPO/packages/provider" ;;
    provider-ios) echo "$REPO/packages/provider-ios" ;;
    web)          echo "$REPO/packages/web" ;;
  esac
}

# Sets PROGRAM to the service's command as an ARRAY: a release lives under
# "Application Support", and an unquoted string split that path at the space.
service_program() {
  local node; node="$(command -v node)"
  if [ "$MODE" = "prod" ]; then
    # Built artifact: no `tsx`, no on-the-fly compilation, no repo needed to run.
    case "$1" in
      server)       PROGRAM=("$node" "$REPO/packages/server/dist/index.js") ;;
      provider)     PROGRAM=("$node" "$REPO/packages/provider/dist/index.js") ;;
      provider-ios) PROGRAM=("$node" "$REPO/packages/provider-ios/dist/index.js") ;;
    esac
    return
  fi

  case "$1" in
    # No `watch`: reload-on-change is for working on the code; here the point is
    # that a crash ends the process so it can be brought back up.
    server)       PROGRAM=("$REPO/packages/server/node_modules/.bin/tsx" src/index.ts) ;;
    provider)     PROGRAM=("$REPO/packages/provider/node_modules/.bin/tsx" src/index.ts) ;;
    provider-ios) PROGRAM=("$REPO/packages/provider-ios/node_modules/.bin/tsx" src/index.ts) ;;
    web)          PROGRAM=("$REPO/packages/web/node_modules/.bin/vite") ;;
  esac
}

# `farm.sh __program <service>` - one argument per line, for checking the quoting.
service_port() {
  case "$1" in
    server)       echo 28001 ;;
    provider)     echo 28003 ;;
    provider-ios) echo 27905 ;;
    web)          echo 28000 ;;
  esac
}

# Every port a service listens on. The server also runs the certificate page
# (CERT_PORT, 28099); waiting only for 28001 let a quick start hit EADDRINUSE on it.
service_ports() {
  case "$1" in
    server) echo "28001 ${CERT_PORT:-28099}" ;;
    *)      service_port "$1" ;;
  esac
}

port_pid() {
  # `lsof` with no results exits with code 1 - under `set -e` that crashed the
  # script instead of meaning "port free".
  lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | awk 'NR==2 {print $2}' || true
}

# Whether the server runs over https.
#
# The supervisor asks `/healthz`, so it must ask over the same protocol the
# server answers on. An http request to a TLS server always fails - and then the
# supervisor treats a healthy service as dead and restarts it every ten seconds.
# This really happened: after enabling the certificate the interface kept losing
# its connection, phones dropped off the list, and requests came back "connection
# refused" because the server was mid-restart again.
#
# We read the same entry the services use instead of keeping a separate setting -
# two sources of truth would diverge on the first change.
server_scheme() {
  if grep -qE '^[[:space:]]*TLS_CERT[[:space:]]*=[[:space:]]*[^[:space:]#]' "$REPO/.env" 2>/dev/null; then
    echo https
  else
    echo http
  fi
}

service_health_url() {
  case "$1" in
    server)       echo "$(server_scheme)://localhost:28001/healthz" ;;
    provider)     echo "http://localhost:28003/healthz" ;;
    provider-ios) echo "http://localhost:27905/healthz" ;;
    web)          echo "http://localhost:28000/" ;;
  esac
}

is_healthy() {
  local code
  # `-k` because the farm certificate is from our own CA, which `curl` doesn't
  # know. The supervisor checks whether the service responds, not whom to trust.
  code="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 5 "$(service_health_url "$1")" 2>/dev/null || echo 000)"
  [ "$code" = "200" ]
}

# Size-capped logs. Services write with `>>` (O_APPEND), so copy-and-truncate
# works under a running process: the next write lands at the start of the
# emptied file. A server log reached 14M lines before this existed.
LOG_MAX_BYTES=$(( ${MDF_LOG_MAX_MB:-50} * 1024 * 1024 ))
LOG_KEEP=3
rotate_logs() {
  local f size i
  for f in "$LOGS"/*.log; do
    [ -f "$f" ] || continue
    size=$(wc -c < "$f" 2>/dev/null || echo 0)
    [ "$size" -gt "$LOG_MAX_BYTES" ] || continue
    for (( i=LOG_KEEP-1; i>=1; i-- )); do
      [ -f "$f.$i" ] && mv -f "$f.$i" "$f.$((i+1))"
    done
    cp "$f" "$f.1" && : > "$f"
  done
}

log_line() {
  echo "$(date '+%Y-%m-%d %H:%M:%S')  $*" >> "$LOGS/nadzorca.log"
}

# Stops a service together with its children.
#
# `tsx` is only a wrapper: it runs the real service as a child process. Killing
# just the recorded PID left an orphaned process still holding the port - a new
# start failed on the busy port and the supervisor fell into a restart loop. So
# the port decides: whoever listens on it is the service.
stop_service() {
  local u="$1"
  local pidfile="$STATE/$u.pid"
  local ports; ports="$(service_ports "$u")"

  if [ -f "$pidfile" ]; then
    local pid; pid="$(cat "$pidfile")"
    pkill -TERM -P "$pid" 2>/dev/null || true
    kill -TERM "$pid" 2>/dev/null || true
  fi

  local port listener busy
  for port in $ports; do
    listener="$(port_pid "$port")"
    [ -n "$listener" ] && kill -TERM $listener 2>/dev/null || true
  done

  # Wait for the ports to free up, because only that means "really gone".
  for _ in 1 2 3 4 5 6 7 8; do
    busy=""
    for port in $ports; do [ -n "$(port_pid "$port")" ] && busy=1; done
    [ -z "$busy" ] && return 0
    sleep 1
  done

  for port in $ports; do
    listener="$(port_pid "$port")"
    [ -n "$listener" ] && kill -9 $listener 2>/dev/null || true
  done
  sleep 1
}

start_service() {
  local u="$1"
  local pidfile="$STATE/$u.pid"

  stop_service "$u"

  cd "$(service_dir "$u")"
  service_program "$u"
  nohup "${PROGRAM[@]}" >> "$LOGS/$u.log" 2>&1 &
  echo $! > "$pidfile"
  date +%s > "$STATE/$u.start"
  log_line "started $u (pid $(cat "$pidfile"))"
}

in_grace() {
  local file="$STATE/$1.start"
  [ -f "$file" ] || return 1
  local elapsed=$(( $(date +%s) - $(cat "$file") ))
  [ "$elapsed" -lt "$GRACE" ]
}

supervisor_loop() {
  log_line "supervisor started"
  # A sleeping Mac freezes adb, the go-ios tunnel and XCTest: overnight every
  # dark wake (~16 min) killed WDA. While the farm runs, the machine stays awake
  # (-s: system sleep on AC power, -i: idle sleep; the display may still sleep).
  # Tied to this process, so stopping the farm lifts it. MDF_ALLOW_SLEEP=1 opts out.
  if [ "${MDF_ALLOW_SLEEP:-}" != "1" ] && command -v caffeinate >/dev/null 2>&1; then
    caffeinate -is -w $$ &
    log_line "keeping the machine awake while the farm runs (caffeinate; MDF_ALLOW_SLEEP=1 to allow sleep)"
  fi
  while true; do
    rotate_logs
    for u in "${SERVICES[@]}"; do
      is_healthy "$u" && continue
      in_grace "$u" && continue
      log_line "service $u not responding - starting it"
      start_service "$u"
    done
    sleep "$INTERVAL"
  done
}

cmd_start() {
  # `start prod` switches the mode permanently - later invocations (status,
  # restart) will see the same thing that's actually running.
  if [ "${1:-}" = "prod" ] || [ "${1:-}" = "dev" ]; then
    MODE="$1"
    echo "$MODE" > "$MODE_FILE"
    # The saved/explicit list wins; the mode only picks the default.
    resolve_services
  fi

  if [ "$MODE" = "prod" ] && [ ! -f "$REPO/packages/server/dist/index.js" ]; then
    echo "No built artifact. Run: pnpm build"
    exit 1
  fi

  if [ -f "$STATE/nadzorca.pid" ] && kill -0 "$(cat "$STATE/nadzorca.pid")" 2>/dev/null; then
    echo "supervisor already running (pid $(cat "$STATE/nadzorca.pid"))"
    exit 0
  fi

  rotate_logs
  for u in "${SERVICES[@]}"; do
    is_healthy "$u" || start_service "$u"
  done

  # Absolute path: starting services does `cd`, so a relative $0 (e.g.
  # ./ops/farm.sh) no longer resolves and the supervisor dies silently.
  nohup "$REPO/ops/farm.sh" __loop >> "$LOGS/nadzorca.log" 2>&1 &
  echo $! > "$STATE/nadzorca.pid"
  echo "supervisor started (pid $(cat "$STATE/nadzorca.pid")), checks every ${INTERVAL}s"
}

cmd_stop() {
  if [ -f "$STATE/nadzorca.pid" ]; then
    kill "$(cat "$STATE/nadzorca.pid")" 2>/dev/null && echo "stopped supervisor" || true
    rm -f "$STATE/nadzorca.pid"
  fi
  for u in "${SERVICES[@]}"; do
    stop_service "$u"
    rm -f "$STATE/$u.pid"
    echo "stopped $u"
  done
  log_line "stopped everything"
}

# Restart with no arguments ALSO covers the supervisor.
#
# The supervisor is a long-running bash process - once started it won't reload
# changes to this file. Reloading only the services after a code update thus left
# the old supervision logic running against new services. That cost an hour of
# hunting: after enabling TLS the supervisor kept checking the server's health
# over http, judged it dead and restarted it every ten seconds, which from the
# outside looked like random connection drops.
#
# With a service name (`restart server`) only the reload happens - that's about
# one service, not a farm update.
cmd_restart() {
  if [ $# -eq 0 ]; then
    cmd_stop
    sleep 1
    cmd_start
    return
  fi

  for u in "$@"; do
    start_service "$u"
    echo "reloaded $u"
  done
}

cmd_status() {
  local supervisor="stopped"
  if [ -f "$STATE/nadzorca.pid" ] && kill -0 "$(cat "$STATE/nadzorca.pid")" 2>/dev/null; then
    supervisor="running (pid $(cat "$STATE/nadzorca.pid"))"
  fi
  echo "mode: $MODE"
  echo "release: $(node -p "require('$REPO/package.json').version" 2>/dev/null || echo ?) ($REPO)"
  echo "services: ${SERVICES[*]}"
  echo "supervisor: $supervisor"
  echo
  printf '%-10s %-8s %-9s %s\n' SERVICE PID HEALTH UPTIME
  for u in "${SERVICES[@]}"; do
    local pid time="-"
    pid="$(port_pid "$(service_port "$u")")"
    pid="${pid:--}"
    if [ -f "$STATE/$u.start" ]; then
      time="$(( ( $(date +%s) - $(cat "$STATE/$u.start") ) / 60 )) min"
    fi
    printf '%-10s %-8s %-9s %s\n' "$u" "$pid" "$(is_healthy "$u" && echo ok || echo DOWN)" "$time"
  done
  echo
  echo "restarts: tail $LOGS/nadzorca.log"
}

# Exit 0 only if every service of this machine answers /healthz - for ops/deploy.sh.
cmd_health() {
  local bad=0
  for u in "${SERVICES[@]}"; do
    is_healthy "$u" || { echo "$u: DOWN"; bad=1; }
  done
  return "$bad"
}

case "${1:-}" in
  start)    shift; cmd_start "$@" ;;
  stop)     cmd_stop ;;
  restart)  shift; cmd_restart "$@" ;;
  status)   cmd_status ;;
  health)   cmd_health ;;
  logs)     tail -n 60 -f "$LOGS/${2:-nadzorca}.log" ;;
  __loop)  supervisor_loop ;;
  __program) service_program "$2"; printf '%s\n' "${PROGRAM[@]}" ;;
  *)
    echo "Usage: $0 {start|stop|restart [service]|status|logs [service]}"
    echo
    echo "  start [dev|prod]  brings services up and watches them"
    echo "                    prod: built artifact, interface from the server (no Vite)"
    echo "  status   process and health state"
    echo "  stop     stops everything - do this before working with 'pnpm dev'"
    exit 1
    ;;
esac
