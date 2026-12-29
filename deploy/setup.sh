#!/usr/bin/env bash
# Installs or updates SystemCraft on an Ubuntu (22.04, 24.04) or Debian (12, 13) VM.
#
#   sudo bash setup.sh --zip /tmp/systemcraft.zip --domain app.example.com --https --email you@example.com
#   sudo bash setup.sh --zip /tmp/systemcraft.zip     # an update: the choices of the first run are remembered
#   sudo bash deploy/setup.sh                         # from the unpacked project folder instead of a zip
#   sudo -E bash setup.sh ...                         # behind an HTTP proxy (keeps http_proxy and https_proxy)
#
# It is safe to run again. It stops at the first error and says which step failed. The running version is replaced
# only once the new one is built, and comes back by itself when the new one does not pass its self-check.
#   0. checks the machine: system, memory, disk, internet access, ports, half-finished apt installs
#   1. installs nginx and tools with apt, and the newest Node.js 24 from nodejs.org (checksum verified)
#   2. prepares the new version in /opt/systemcraft.new, as the user systemcraft-build. The zip of a release is built
#      already and only gets its packages; any other copy of the project is built and tested here
#   3. gives the result to root, so that the server cannot change its own code or the scripts that root runs
#   4. puts it in place as /opt/systemcraft and starts it as the user systemcraft
#   5. sets up nginx, with a Let's Encrypt certificate when HTTPS is on
#   6. turns on the firewall and automatic security updates
#   7. checks a known result through nginx
# Kept between runs: /etc/systemcraft (settings) and /var/lib/systemcraft (data). Log: /var/log/systemcraft-setup.log
#
# Remembered in /etc/systemcraft/setup.conf:
#   --domain NAME       the site's name (default: _ , which answers on the VM's address)
#   --https             HTTPS with Let's Encrypt. Needs --domain, --email, and DNS for the domain pointing at this VM.
#                       This accepts the Let's Encrypt subscriber agreement for you. --no-https turns it off
#   --email ADDRESS     contact address for Let's Encrypt
#   --http-port N       the port nginx listens on without HTTPS (default 80)
#   --no-firewall       leave the VM's firewall (ufw) alone. By default only SSH and the web ports stay open.
#                       --firewall turns it on again
#   --no-auto-updates   leave system updates alone. By default security updates install every night, and the VM
#                       restarts at 04:00 when one needs it. --auto-updates turns them on again
# Only for this run:
#   --app-port N        local port of the server behind nginx (default 8080; kept in systemcraft.env)
#   --ssh-keys-only     turn off SSH sign-in with a password. Refused while you have no SSH key on this VM
#   --node-mirror URL   download Node.js from this copy of https://nodejs.org/dist
#   --add-swap          make a 2 GB swap file when the VM has under 2 GB of memory and no swap
#   --skip-tests        skip npm test when building here (not recommended)
#   --rollback          put back the version from before the last update, and nothing else. Run it again to undo it
#   -h, --help          show this help
set -Eeuo pipefail
umask 022

APP_DIR=/opt/systemcraft
NEW_DIR=$APP_DIR.new
PREV_DIR=$APP_DIR.prev
ENV_DIR=/etc/systemcraft
ENV_FILE=$ENV_DIR/systemcraft.env
CONF_FILE=$ENV_DIR/setup.conf
DATA_DIR=/var/lib/systemcraft
NODE_HOME=/opt/systemcraft-node
NODE_BIN=$NODE_HOME/current/bin/node
NODE_WANT=24
SVC_USER=systemcraft
BUILD_USER=systemcraft-build
BUILD_HOME=/var/cache/systemcraft-build
SITE=/etc/nginx/sites-available/systemcraft
ACME_DIR=/var/www/systemcraft-acme
LOG=/var/log/systemcraft-setup.log
NODE_MIRROR=https://nodejs.org/dist
ZIP="" APP_PORT="" SKIP_TESTS=0 ROLLBACK=0 ADD_SWAP=0 SSH_KEYS_ONLY=0 ARMED=0
# empty: not given on the command line
DOMAIN="" HTTPS="" EMAIL="" HTTP_PORT="" FIREWALL="" AUTO_UPDATES=""

STEP="starting"
ok()   { printf '\033[1;32m    %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m    %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die()  {
  trap - ERR
  printf '\n\033[1;31mSETUP FAILED during: %s\n%s\033[0m\n' "$STEP" "$*" >&2
  [ -f "$LOG" ] && printf '\nFull log: %s\n' "$LOG" >&2
  exit 1
}
trap 'die "Command failed (line $LINENO): $BASH_COMMAND"' ERR
step() { STEP="$*"; printf '\n\033[1;34m==> %s\033[0m\n' "$*"; printf '\n===== %s  %s\n' "$(date '+%F %T')" "$*" >>"$LOG"; }
# run CMD...: quietly into the log; on failure print the last lines and stop
run() {
  printf '+ %s\n' "$*" >>"$LOG"
  if ! "$@" >>"$LOG" 2>&1; then tail -n 40 "$LOG" | sed 's/^/      /' >&2; die "Command failed: $*"; fi
}

need_val() { [ -n "${2:-}" ] && [ "${2#--}" = "$2" ] || die "$1 needs a value (see --help)"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --zip) need_val "$1" "${2:-}"; ZIP="$2"; shift ;;
    --domain) need_val "$1" "${2:-}"; DOMAIN="$2"; shift ;;
    --email) need_val "$1" "${2:-}"; EMAIL="$2"; shift ;;
    --http-port) need_val "$1" "${2:-}"; HTTP_PORT="$2"; shift ;;
    --app-port) need_val "$1" "${2:-}"; APP_PORT="$2"; shift ;;
    --node-mirror) need_val "$1" "${2:-}"; NODE_MIRROR="${2%/}"; shift ;;
    --https) HTTPS=1 ;;
    --no-https) HTTPS=0 ;;
    --firewall) FIREWALL=1 ;;
    --no-firewall) FIREWALL=0 ;;
    --auto-updates) AUTO_UPDATES=1 ;;
    --no-auto-updates) AUTO_UPDATES=0 ;;
    --ssh-keys-only) SSH_KEYS_ONLY=1 ;;
    --add-swap) ADD_SWAP=1 ;;
    --skip-tests) SKIP_TESTS=1 ;;
    --rollback) ROLLBACK=1 ;;
    -h|--help) awk 'NR > 1 { if (!/^#/) exit; sub(/^# ?/, ""); print }' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
  shift
done
[ "$(id -u)" = 0 ] || die "Run it as root: sudo bash $0"
touch "$LOG"; chmod 600 "$LOG"
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# ---------------------------------------------------------------- choices: this run's, then the remembered ones
saved() { [ ! -f "$CONF_FILE" ] || sed -n "s/^$1=//p" "$CONF_FILE" | tail -n1; }
if [ ! -f "$CONF_FILE" ] && [ -f "$SITE" ]; then
  # installed by a version that remembered nothing: read what it set up, so that an update does not undo it
  [ -n "$DOMAIN" ] || DOMAIN=$(sed -n 's/^ *server_name \([^ ;]*\).*/\1/p' "$SITE" | head -n1)
  if [ -z "$HTTPS" ] && grep -q '^ *ssl_certificate ' "$SITE"; then HTTPS=1; fi
  [ -n "$HTTP_PORT" ] || HTTP_PORT=$(sed -n 's/^ *listen \([0-9]*\);.*/\1/p' "$SITE" | head -n1)
  [ -n "$FIREWALL" ] || FIREWALL=0
fi
DOMAIN=${DOMAIN:-$(saved DOMAIN)}; DOMAIN=${DOMAIN:-_}
HTTPS=${HTTPS:-$(saved HTTPS)}; HTTPS=${HTTPS:-0}
EMAIL=${EMAIL:-$(saved EMAIL)}
HTTP_PORT=${HTTP_PORT:-$(saved HTTP_PORT)}; HTTP_PORT=${HTTP_PORT:-80}
FIREWALL=${FIREWALL:-$(saved FIREWALL)}; FIREWALL=${FIREWALL:-1}
AUTO_UPDATES=${AUTO_UPDATES:-$(saved AUTO_UPDATES)}; AUTO_UPDATES=${AUTO_UPDATES:-1}
[ -n "$APP_PORT" ] || [ ! -f "$ENV_FILE" ] || APP_PORT=$(sed -n 's/^PORT=\([0-9]*\).*/\1/p' "$ENV_FILE" | tail -n1)
APP_PORT=${APP_PORT:-8080}

port_ok() { [[ $1 =~ ^[0-9]{1,5}$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
port_ok "$HTTP_PORT" || die "--http-port must be a port number"
port_ok "$APP_PORT" || die "--app-port must be a port number"
[ "$DOMAIN" = _ ] || [[ $DOMAIN =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "--domain must be a plain name such as app.example.com"
CERT_DIR=/etc/letsencrypt/live/$DOMAIN
if [ "$HTTPS" = 1 ]; then
  [ "$DOMAIN" != _ ] || die "--https needs --domain app.example.com"
  [ "$HTTP_PORT" = 80 ] || die "--https needs port 80, where Let's Encrypt checks the domain"
  [ -n "$EMAIL" ] || [ -s "$CERT_DIR/fullchain.pem" ] || die "--https needs --email you@example.com for Let's Encrypt"
fi

PROXY_ENV=()
for v in http_proxy https_proxy no_proxy HTTP_PROXY HTTPS_PROXY NO_PROXY; do [ -z "${!v:-}" ] || PROXY_ENV+=("$v=${!v}"); done
LOCAL=(curl -sS --noproxy '*' --max-time 30)

# ---------------------------------------------------------------- the running version, and going back to it
install_units() { # the service, backup and health units that belong to the version in APP_DIR
  local unit
  sed -e "s#^ExecStart=.*#ExecStart=$NODE_BIN dist/server.js#" "$APP_DIR/deploy/systemcraft.service" >/etc/systemd/system/systemcraft.service
  for unit in backup health; do
    sed -e "s#^Environment=HEALTH_URL=.*#Environment=HEALTH_URL=http://127.0.0.1:$APP_PORT#" "$APP_DIR/deploy/systemcraft-$unit.service" >"/etc/systemd/system/systemcraft-$unit.service"
    install -m 644 "$APP_DIR/deploy/systemcraft-$unit.timer" "/etc/systemd/system/systemcraft-$unit.timer"
  done
  systemctl daemon-reload
}
serve() { # start what is in APP_DIR, and wait until its self-check (a known result) passes
  install_units || return 1
  systemctl reset-failed systemcraft 2>/dev/null || true # its count of restarts goes back to 0
  systemctl restart systemcraft || return 1
  for _ in $(seq 1 40); do
    "${LOCAL[@]}" -f "http://127.0.0.1:$APP_PORT/healthz" >/dev/null 2>&1 && return 0
    [ "$(systemctl show -p NRestarts --value systemcraft)" -lt 3 ] || return 1 # it keeps ending
    sleep 1
  done
  return 1
}
undo_update() {
  local code=$?
  if [ "$code" != 0 ] && [ "$ARMED" = 1 ]; then
    ARMED=0; trap - ERR
    rm -rf "$APP_DIR.failed"
    if mv "$APP_DIR" "$APP_DIR.failed" && mv "$APP_DIR.before" "$APP_DIR" && serve; then printf '\n\033[1;33mThe version from before runs again. The failed one is in %s.\033[0m\n' "$APP_DIR.failed" >&2
    else printf '\n\033[1;31mThe version from before could not be started either. Look at: journalctl -u systemcraft -n 50\033[0m\n' >&2; fi
  elif [ "$code" != 0 ] && [ -d "$NEW_DIR" ] && [ -f "$APP_DIR/dist/server.js" ]; then
    printf '\nThe running version was not touched.\n' >&2
  fi
  exit "$code"
}
trap undo_update EXIT
swap() { rm -rf "$APP_DIR.swap"; mv "$APP_DIR" "$APP_DIR.swap" && mv "$PREV_DIR" "$APP_DIR" && mv "$APP_DIR.swap" "$PREV_DIR"; }
if [ "$ROLLBACK" = 1 ]; then
  step "Going back to the version before the last update"
  [ -f "$PREV_DIR/dist/server.js" ] || die "There is no earlier version in $PREV_DIR."
  chown -R root:root "$PREV_DIR"
  if ! { swap && serve; }; then
    swap && serve || die "Neither version starts. Look at: journalctl -u systemcraft -n 50"
    die "The earlier version did not start, or its self-check failed, so the newer one runs again."
  fi
  ok "the version from before the last update runs again; the newer one is in $PREV_DIR"
  exit 0
fi

# ---------------------------------------------------------------- 0. checks
step "0/7 Checking this machine"
command -v apt-get >/dev/null || die "This script needs Ubuntu or Debian (apt-get was not found)."
[ -d /run/systemd/system ] || die "systemd is not running on this machine."
. /etc/os-release
info "system: ${PRETTY_NAME:-unknown}"
case "$(uname -m)" in
  x86_64|amd64) NODE_ARCH=x64 ;;
  aarch64|arm64) NODE_ARCH=arm64 ;;
  *) die "Unsupported processor: $(uname -m). SystemCraft runs on x86_64 and arm64." ;;
esac
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
SWAP_MB=$(awk '/SwapTotal/ {print int($2/1024)}' /proc/meminfo)
info "processors: $(nproc), memory: $MEM_MB MB, swap: $SWAP_MB MB"
if [ "$MEM_MB" -lt 1900 ] && [ "$SWAP_MB" -lt 1000 ]; then
  if [ "$ADD_SWAP" = 1 ]; then
    if [ ! -f /swapfile-systemcraft ]; then
      fallocate -l 2G /swapfile-systemcraft 2>>"$LOG" || run dd if=/dev/zero of=/swapfile-systemcraft bs=1M count=2048
      chmod 600 /swapfile-systemcraft
      run mkswap /swapfile-systemcraft
    fi
    run swapon /swapfile-systemcraft
    grep -q '^/swapfile-systemcraft ' /etc/fstab || echo '/swapfile-systemcraft none swap sw 0 0' >>/etc/fstab
    ok "added a 2 GB swap file (/swapfile-systemcraft)"
  else warn "Under 2 GB of memory and no swap: the build may run out of memory. If it does, run this again with --add-swap."; fi
fi
FREE_MB=$(df -Pm /opt | awk 'NR==2 {print $4}')
[ "$FREE_MB" -ge 2500 ] || die "Only $FREE_MB MB free under /opt. The install needs about 2.5 GB."

SSHD=$(command -v sshd || true)
if [ "$SSH_KEYS_ONLY" = 1 ]; then
  [ -n "$SSHD" ] || die "There is no SSH server on this VM."
  KEYS=$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)/.ssh/authorized_keys
  ssh-keygen -lf "$KEYS" >/dev/null 2>&1 || die "${SUDO_USER:-root} has no SSH key on this VM ($KEYS), so turning passwords off would lock you out. Add your key first: ssh-copy-id"
fi

if command -v ss >/dev/null; then
  port_owner() { ss -Hltnp "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n1; }
  OWNER=$(port_owner "$APP_PORT") # Node 24 names itself MainThread
  case "$OWNER" in ''|node|MainThread) ;; *) die "Port $APP_PORT is already used by '$OWNER'. Choose another, for example: --app-port 8090" ;; esac
  OWNER=$(port_owner "$HTTP_PORT")
  case "$OWNER" in ''|nginx) ;; *) die "Port $HTTP_PORT is already used by '$OWNER'. Stop it (sudo systemctl disable --now $OWNER), or choose another port with --http-port." ;; esac
fi

export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1
APT=(apt-get -y -o DPkg::Lock::Timeout=600 -o Acquire::Retries=3 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
if [ -n "$(dpkg --audit 2>/dev/null)" ]; then
  warn "An earlier apt install stopped half-way. Finishing it."
  run dpkg --configure -a
  run "${APT[@]}" -f install
fi
ok "ready"

# ---------------------------------------------------------------- 1. packages
step "1/7 Installing system packages and Node.js $NODE_WANT"
# a new VM often runs its own updates in the first minutes, and holds the lock on the package lists
for i in $(seq 1 30); do
  UPDATE=$("${APT[@]}" update 2>&1) && break
  printf '%s\n' "$UPDATE" >>"$LOG"
  if ! grep -q 'Could not get lock' <<<"$UPDATE"; then warn "apt-get update reported errors, often one broken extra repository. Carrying on; details in $LOG"; break; fi
  [ "$i" != 1 ] || info "another apt process is running; waiting for it (up to 5 minutes)"
  sleep 10
done
PACKAGES=(ca-certificates curl gnupg rsync unzip nginx openssl)
[ "$HTTPS" = 0 ] || PACKAGES+=(certbot)
[ "$FIREWALL" = 0 ] || PACKAGES+=(ufw)
[ "$AUTO_UPDATES" = 0 ] || PACKAGES+=(unattended-upgrades)
run "${APT[@]}" install "${PACKAGES[@]}"
env "${PROXY_ENV[@]}" curl -fsS -o /dev/null --max-time 20 --retry 3 https://registry.npmjs.org/ 2>>"$LOG" ||
  die "This VM cannot reach https://registry.npmjs.org/, which the build needs. Behind a proxy, export https_proxy and http_proxy and run: sudo -E bash $0 ..."

install_node() { # the newest release of NODE_WANT, next to the one in use
  local base="$NODE_MIRROR/latest-v$NODE_WANT.x" tmp file name
  tmp=$(mktemp -d)
  env "${PROXY_ENV[@]}" curl -fsSL --retry 3 --max-time 60 "$base/SHASUMS256.txt" -o "$tmp/sums" 2>>"$LOG" || { rm -rf "$tmp"; return 1; }
  file=$(awk -v a="linux-$NODE_ARCH.tar.gz" 'index($2, a) {print $2; exit}' "$tmp/sums"); name=${file%.tar.gz}
  [[ $name =~ ^node-v[0-9.]+-linux-(x64|arm64)$ ]] || { rm -rf "$tmp"; return 1; }
  if [ ! -x "$NODE_HOME/$name/bin/node" ]; then
    env "${PROXY_ENV[@]}" curl -fsSL --retry 5 --retry-all-errors --speed-limit 10000 --speed-time 20 "$base/$file" -o "$tmp/$file" 2>>"$LOG" || { rm -rf "$tmp"; return 1; }
    (cd "$tmp" && grep " $file\$" sums | sha256sum -c - >>"$LOG" 2>&1) || die "The Node.js download did not match its checksum. Run this again."
    mkdir -p "$NODE_HOME"
    tar -xzf "$tmp/$file" -C "$NODE_HOME" --no-same-owner
  fi
  ln -sfn "$NODE_HOME/$name" "$NODE_HOME/current"
  find "$NODE_HOME" -mindepth 1 -maxdepth 1 -type d ! -name "$name" -exec rm -rf {} +
  rm -rf "$tmp"
}
install_node || { [ -x "$NODE_BIN" ] && warn "Node.js could not be updated from $NODE_MIRROR. Keeping $("$NODE_BIN" -v)."; } ||
  die "Node.js could not be downloaded from $NODE_MIRROR. If this network blocks nodejs.org, give a copy of it with --node-mirror."
for b in node npm npx; do ln -sf "$NODE_HOME/current/bin/$b" "/usr/local/bin/$b"; done
ok "node $("$NODE_BIN" -v), $(nginx -v 2>&1)"

# ---------------------------------------------------------------- 2. build, away from the running version
step "2/7 Building the new version in $NEW_DIR (a few minutes)"
id "$SVC_USER" >/dev/null 2>&1 || run useradd --system --home-dir "$DATA_DIR" --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
id "$BUILD_USER" >/dev/null 2>&1 || run useradd --system --home-dir "$BUILD_HOME" --no-create-home --shell /usr/sbin/nologin "$BUILD_USER"
install -d -o "$BUILD_USER" -g "$BUILD_USER" -m 700 "$BUILD_HOME"
# a cache brought over from another machine can belong to another user number, and npm then refuses to write to it
[ -z "$(find "$BUILD_HOME" -mindepth 1 -maxdepth 2 ! -user "$BUILD_USER" -print -quit)" ] || run chown -R --no-dereference "$BUILD_USER:$BUILD_USER" "$BUILD_HOME"
install -d -o "$SVC_USER" -g "$SVC_USER" -m 700 "$DATA_DIR"
install -d -m 755 "$ENV_DIR"
printf '%s\n' "# written by setup.sh: what the next run uses when an option is left out" "DOMAIN=$DOMAIN" "HTTPS=$HTTPS" "EMAIL=$EMAIL" "HTTP_PORT=$HTTP_PORT" "FIREWALL=$FIREWALL" "AUTO_UPDATES=$AUTO_UPDATES" >"$CONF_FILE"
chmod 600 "$CONF_FILE"

UNZIPPED=""
if [ -n "$ZIP" ]; then
  [ -f "$ZIP" ] || die "Zip not found: $ZIP"
  UNZIPPED=$(mktemp -d)
  run unzip -q -o "$ZIP" -d "$UNZIPPED"
  SRC=$(find "$UNZIPPED" -maxdepth 3 -name package.json -printf '%d %h\n' | sort -n | head -n1 | cut -d' ' -f2-)
else SRC=$(cd "$SCRIPT_DIR/.." && pwd); fi
[ -f "$SRC/package.json" ] && [ -d "$SRC/packages/engine" ] || die "The SystemCraft project was not found in ${ZIP:-$SRC}. Use --zip /path/to/systemcraft.zip, or run deploy/setup.sh from the unpacked folder."
[ "$SRC" != "$APP_DIR" ] || die "This is the installed copy. Give the new version with --zip /path/to/systemcraft.zip"
rm -rf "$NEW_DIR"
BUILT=""; NOT_COPIED=(--exclude node_modules --exclude /data --exclude .git --exclude .env)
# scripts/release.sh leaves a file BUILD
if [ -f "$SRC/BUILD" ] && [ -f "$SRC/dist/server.js" ] && [ -f "$SRC/apps/web/dist/index.html" ]; then BUILT=$(sed -n 's/^version=//p' "$SRC/BUILD"); BUILT=${BUILT:-release}
else NOT_COPIED+=(--exclude /BUILD --exclude /dist --exclude /apps/web/dist); fi
run rsync -a "${NOT_COPIED[@]}" "$SRC"/ "$NEW_DIR"/
chown -R "$BUILD_USER:$BUILD_USER" "$NEW_DIR"

as_builder() { (cd "$NEW_DIR" && runuser -u "$BUILD_USER" -- env -i HOME="$BUILD_HOME" LANG=C.UTF-8 PATH="$NODE_HOME/current/bin:/usr/local/bin:/usr/bin:/bin" "${PROXY_ENV[@]}" "$@"); }
LOW_MEMORY=""; [ "$MEM_MB" -ge 1900 ] || LOW_MEMORY=" The VM has $MEM_MB MB of memory: if the lines above say 'Killed' or 'heap out of memory', run this again with --add-swap."
build() { # with TRIES: a dropped connection ends npm; run again, it goes on from what it has downloaded
  local i; info "$*"; printf '+ %s\n' "$*" >>"$LOG"
  for i in $(seq "${TRIES:-1}"); do as_builder "$@" >>"$LOG" 2>&1 && return 0; [ "$i" = "${TRIES:-1}" ] || { info "interrupted; trying again"; sleep 3; }; done
  tail -n 40 "$LOG" | sed 's/^/      /' >&2; die "This failed: $*.$LOW_MEMORY"
}
if [ -n "$BUILT" ]; then
  TRIES=4 build npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error --maxsockets=8
else
  TRIES=4 build npm ci --no-audit --no-fund --loglevel=error --maxsockets=8
  if [ "$SKIP_TESTS" = 1 ]; then warn "tests skipped"; else build npm test; fi
  build env NODE_OPTIONS=--max-old-space-size=1536 npm run build
fi
[ -f "$NEW_DIR/dist/server.js" ] && [ -f "$NEW_DIR/apps/web/dist/index.html" ] || die "The build did not produce dist/server.js and apps/web/dist/index.html"
if [ -n "$BUILT" ]; then ok "release $BUILT is ready"; else ok "built"; fi

# ---------------------------------------------------------------- 3. root owns the result
step "3/7 Giving the code to root"
# nothing of the build may still run, or change what root is about to take over
pkill -KILL -u "$BUILD_USER" 2>/dev/null || true
chown root:root "$NEW_DIR"; chmod 755 "$NEW_DIR"
chown -R root:root "$NEW_DIR"
chmod -R u+rwX,go+rX,go-w "$NEW_DIR"
# root runs the scripts in here, so they come from the release itself, not from the folder where packages ran code
rm -rf "$NEW_DIR/deploy"
cp -r "$SRC/deploy" "$NEW_DIR/deploy"
chown -R root:root "$NEW_DIR/deploy"; chmod -R u+rwX,go+rX,go-w "$NEW_DIR/deploy"
chmod 755 "$NEW_DIR"/deploy/*.sh
[ -z "$UNZIPPED" ] || rm -rf "$UNZIPPED"
ok "the server can read its code, and cannot change it"

# ---------------------------------------------------------------- 4. in place
step "4/7 Starting the new version"
if [ ! -f "$ENV_FILE" ]; then install -m 600 "$NEW_DIR/deploy/systemcraft.env.example" "$ENV_FILE"; ok "created $ENV_FILE"; fi
if grep -q '^PORT=' "$ENV_FILE"; then sed -i "s/^PORT=.*/PORT=$APP_PORT/" "$ENV_FILE"; else echo "PORT=$APP_PORT" >>"$ENV_FILE"; fi
if [ -f "$APP_DIR/dist/server.js" ]; then
  # the new version may change the database when it starts
  if [ -d /var/lib/systemcraft ]; then
    if ! said=$("$NEW_DIR/deploy/backup.sh" run --local 2>&1); then printf '%s\n' "$said" >&2; die "No backup could be made, so the update was not started. The version from before still runs."; fi
    ok "backed up the data first"
  fi
  rm -rf "$APP_DIR.before"
  mv "$APP_DIR" "$APP_DIR.before"
  mv "$NEW_DIR" "$APP_DIR"
  ARMED=1
else rm -rf "$APP_DIR"; mv "$NEW_DIR" "$APP_DIR"; fi
if ! serve; then
  journalctl -u systemcraft -n 30 --no-pager >&2 || true
  die "The new version did not start, or its self-check failed (its log is above)."
fi
run systemctl enable systemcraft
if [ "$ARMED" = 1 ]; then
  ARMED=0
  rm -rf "$PREV_DIR" "$APP_DIR.failed"; mv "$APP_DIR.before" "$PREV_DIR"; chown -R root:root "$PREV_DIR"
  ok "running; the version from before is in $PREV_DIR (go back with: setup.sh --rollback)"
else ok "running on 127.0.0.1:$APP_PORT"; fi
run systemctl enable --now systemcraft-backup.timer systemcraft-health.timer
run systemctl start systemcraft-backup.service
ok "a backup every night, and a health check every minute"

# ---------------------------------------------------------------- 5. nginx
step "5/7 Setting up nginx"
grep -q 'sites-enabled' /etc/nginx/nginx.conf || die "/etc/nginx/nginx.conf does not include sites-enabled. Add 'include /etc/nginx/sites-enabled/*;' inside its http { } block and run this again."
write_site() { # http|https
  local new; new=$(mktemp)
  sed -e "s/server_name systemcraft.example.com;/server_name $DOMAIN;/" -e "s#proxy_pass http://127.0.0.1:8080;#proxy_pass http://127.0.0.1:$APP_PORT;#" "$APP_DIR/deploy/nginx-systemcraft.conf" >"$new"
  if [ "$1" = https ]; then
    sed -i -e 's/listen 80;/listen 443 ssl http2;/' -e 's/listen \[::\]:80;/listen [::]:443 ssl http2;/' \
      -e "/^ *server_name /r $APP_DIR/deploy/nginx-tls.conf" "$new"
    sed -i "s/systemcraft.example.com/$DOMAIN/g" "$new"
    sed "s/systemcraft.example.com/$DOMAIN/g" "$APP_DIR/deploy/nginx-redirect.conf" >>"$new"
  else sed -i -e "s/listen 80;/listen $HTTP_PORT;/" -e "s/listen \[::\]:80;/listen [::]:$HTTP_PORT;/" "$new"; fi
  [ -f /proc/net/if_inet6 ] || sed -i '/listen \[::\]/d' "$new"
  [ ! -f "$SITE" ] || cp "$SITE" "$SITE.before"
  install -m 644 "$new" "$SITE"; rm -f "$new"
  ln -sf "$SITE" /etc/nginx/sites-enabled/systemcraft
  if [ "$DOMAIN" = _ ] && [ "$HTTP_PORT" = 80 ]; then rm -f /etc/nginx/sites-enabled/default; fi
  local said
  if ! said=$(nginx -t 2>&1); then
    printf '%s\n' "$said" | sed 's/^/      /' >&2
    if [ -f "$SITE.before" ]; then mv "$SITE.before" "$SITE"; else rm -f "$SITE" /etc/nginx/sites-enabled/systemcraft; fi
    die "nginx rejected its new settings (its message is above). The ones from before are back."
  fi
  rm -f "$SITE.before"
  if systemctl is-active --quiet nginx; then run systemctl reload nginx; else run systemctl restart nginx; fi
}
run systemctl enable nginx
if [ "$HTTPS" = 1 ]; then
  install -d -m 755 "$ACME_DIR" /etc/letsencrypt/renewal-hooks/deploy
  printf '#!/bin/sh\n# nginx reads a renewed certificate only when it reloads\nsystemctl reload nginx\n' >/etc/letsencrypt/renewal-hooks/deploy/systemcraft
  chmod 755 /etc/letsencrypt/renewal-hooks/deploy/systemcraft
  # with a certificate, HTTPS stays on throughout
  if [ -s "$CERT_DIR/fullchain.pem" ]; then write_site https; else write_site http; fi
  if ! openssl x509 -checkend 86400 -noout -in "$CERT_DIR/fullchain.pem" >/dev/null 2>&1; then
    run certbot certonly --webroot -w "$ACME_DIR" -d "$DOMAIN" --cert-name "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" ${SC_ACME_SERVER:+--server "$SC_ACME_SERVER"}
    write_site https
  fi
  run systemctl enable --now certbot.timer
  ok "https://$DOMAIN, with a certificate until $(openssl x509 -enddate -noout -in "$CERT_DIR/fullchain.pem" | cut -d= -f2), renewed by itself"
else
  write_site http
  ok "http, port $HTTP_PORT, name $DOMAIN"
fi

# ---------------------------------------------------------------- 6. the machine
step "6/7 Firewall and security updates"
[ -z "$SSHD" ] || mkdir -p /run/sshd
if [ "$FIREWALL" = 1 ]; then
  # "port", a port given with ListenAddress, and the ports systemd listens on for SSH
  SSH_PORTS=$([ -z "$SSHD" ] || {
    "$SSHD" -T 2>>"$LOG" | awk '$1 == "port" {print $2} $1 == "listenaddress" {n = split($2, a, ":"); print a[n]}'
    ! systemctl is-active --quiet ssh.socket || systemctl show -p Listen --value ssh.socket | grep -oE '[0-9]+ \(Stream\)' | cut -d' ' -f1
  } | grep -E '^[0-9]+$' | sort -un)
  if [ -n "$SSHD" ] && [ -z "$SSH_PORTS" ]; then warn "The port of the SSH server could not be read, so the firewall stays as it is: turning it on could lock you out."
  else
    for p in $SSH_PORTS "$HTTP_PORT" $([ "$HTTPS" = 0 ] || echo 443); do run ufw allow "$p/tcp"; done
    run ufw --force enable
    ok "open ports: $(echo $SSH_PORTS "$HTTP_PORT" $([ "$HTTPS" = 0 ] || echo 443)); everything else is closed"
  fi
else warn "the VM's firewall is left as it is (--firewall turns it on)"; fi
UPDATES=/etc/apt/apt.conf.d/52systemcraft
if [ "$AUTO_UPDATES" = 1 ]; then
  cat >"$UPDATES" <<'CONF'
// written by SystemCraft's setup.sh: security updates every night, and a restart at 04:00 when one needs it
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
CONF
  run systemctl enable --now apt-daily.timer apt-daily-upgrade.timer
  ok "security updates install every night; the VM restarts at 04:00 when one needs it"
else rm -f "$UPDATES"; warn "automatic security updates are left as they are (--auto-updates turns them on)"; fi
if [ "$SSH_KEYS_ONLY" = 1 ]; then
  DROP_IN=/etc/ssh/sshd_config.d/00-systemcraft.conf
  printf '%s\n' "# written by SystemCraft's setup.sh" "PasswordAuthentication no" "KbdInteractiveAuthentication no" "PermitRootLogin prohibit-password" "MaxAuthTries 4" >"$DROP_IN"
  # read whole, then searched: `grep -q` stops at the first match, and pipefail would take the broken pipe for a failure
  TAKEN=$("$SSHD" -t 2>>"$LOG" && "$SSHD" -T 2>>"$LOG" || true)
  if ! grep -qx 'passwordauthentication no' <<<"$TAKEN"; then rm -f "$DROP_IN"; die "The SSH server did not take the setting, so nothing was changed there."; fi
  run systemctl reload-or-restart ssh
  ok "SSH takes keys only. Keep this window open, and check in a second one that you can still sign in"
fi

# ---------------------------------------------------------------- 7. checks, the way a visitor comes in
if [ "$HTTPS" = 1 ]; then BASE_URL="https://$DOMAIN"; LOCAL+=(--resolve "$DOMAIN:443:127.0.0.1" --resolve "$DOMAIN:80:127.0.0.1")
else BASE_URL="http://127.0.0.1:$HTTP_PORT"; [ "$DOMAIN" = _ ] || LOCAL+=(-H "Host: $DOMAIN"); fi
step "7/7 Checking the site ($BASE_URL)"
PASS=1
check() { if [ "$2" = 1 ]; then ok "$1: OK"; else warn "$1: FAIL"; PASS=0; fi; }
PAGE=$("${LOCAL[@]}" -f "$BASE_URL/" 2>>"$LOG" || true)
check "web page" "$(grep -qi '<div id="root"' <<<"$PAGE" && echo 1 || echo 0)"
RUN=$("${LOCAL[@]}" -H 'content-type: application/json' --data @"$APP_DIR/deploy/golden-w1.json" "$BASE_URL/api/engine/run" 2>>"$LOG" || true)
GOT=$("$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const r=JSON.parse(s);console.log(r.verdict,r.monthlyCost.value,r.latency.mean.value)}catch{console.log("no answer")}})' <<<"$RUN")
check "known result (FEASIBLE, \$322.15, 127.09 ms)" "$([ "$GOT" = "FEASIBLE 322.15 127.09" ] && echo 1 || echo 0)"
if [ "$HTTPS" = 1 ]; then
  check "http goes to https" "$([ "$("${LOCAL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "http://$DOMAIN/" 2>>"$LOG")" = "301 https://$DOMAIN/" ] && echo 1 || echo 0)"
fi
echo
[ "$PASS" = 1 ] || { printf '\033[1;31mFAIL: SystemCraft runs, but a check failed (see above). Logs: journalctl -u systemcraft -n 100\033[0m\n'; exit 2; }
printf '\033[1;32mPASS: SystemCraft is running.\033[0m\n\nNext steps:\n'
SHOWN=$BASE_URL
if [ "$HTTPS" = 0 ]; then SHOWN="http://$([ "$DOMAIN" != _ ] && echo "$DOMAIN" || hostname -I | awk '{print $1}')$([ "$HTTP_PORT" = 80 ] || echo ":$HTTP_PORT")"; fi
echo "  - Open $SHOWN. Your cloud's own firewall must allow TCP $HTTP_PORT$([ "$HTTPS" = 0 ] || echo " and 443")."
[ "$HTTPS" = 1 ] || echo "  - Turn on HTTPS: the page refuses people's AI keys without it. Add --domain, --https and --email."
[ -s "$ENV_DIR/alerts.env" ] || echo "  - Nobody is told when something breaks yet: put ALERT_WEBHOOK_URL=https://... in $ENV_DIR/alerts.env"
echo "  - Have a service outside this VM check $SHOWN/healthz every minute (docs/OPERATIONS.md)."
echo "  - Update with: sudo bash $APP_DIR/deploy/setup.sh --zip /tmp/systemcraft.zip"
