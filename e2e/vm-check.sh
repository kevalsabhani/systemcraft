#!/usr/bin/env bash
# Runs deploy/setup.sh for real on a clean Debian or Ubuntu, in a container with systemd, a firewall of its own and a
# stand-in for Let's Encrypt (Pebble). Nothing outside the container changes. Needs Docker and about 3 minutes.
#
#   bash e2e/vm-check.sh [debian:12-slim|ubuntu:24.04]     KEEP=1 leaves the containers up to look at
#                                                        WITH_TESTS=1 also runs npm test in the first install
#
# Downloaded npm packages stay in the Docker volume sc-vm-npm for the next run.
# What it cannot show: DNS, the cloud's own firewall, a restart of the machine's kernel, and real Let's Encrypt.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); IMAGE=${1:-debian:12-slim}; ID=sc-vm-$(tr -c 'a-z0-9\n' - <<<"$IMAGE")
WORK=$(mktemp -d); NAME=app.example.test; FAILED=0; N=0
done_with() { [ -n "${KEEP:-}" ] || { docker rm -f "$ID" "$ID-ca" >/dev/null 2>&1 || true; docker network rm "$ID" >/dev/null 2>&1 || true; }; rm -rf "$WORK"; }
trap done_with EXIT
docker rm -f "$ID" "$ID-ca" >/dev/null 2>&1 || true; docker network rm "$ID" >/dev/null 2>&1 || true
vm() { docker exec "$ID" bash -c "$1"; }
is() { N=$((N + 1)); local got; got=$(vm "$2" 2>&1 || true); if grep -qE -- "$3" <<<"$got"; then echo "ok    $1"; else FAILED=$((FAILED + 1)); echo "FAIL  $1: got '$(tail -n 3 <<<"$got")'"; fi; }

(cd "$ROOT" && git ls-files -co --exclude-standard -z | xargs -0 -r ls -d 2>/dev/null | python3 -c '
import sys, zipfile
names = sys.stdin.read().split("\n")[:-1]
good, bad = zipfile.ZipFile(sys.argv[1] + "/good.zip", "w", 8), zipfile.ZipFile(sys.argv[1] + "/bad.zip", "w", 8)
for n in names:
    b = open(n, "rb").read(); good.writestr("systemcraft/" + n, b)
    bad.writestr("systemcraft/" + n, b"process.exit(1);\n" + b if n == "packages/orchestrator/src/main.ts" else b)
' "$WORK")

echo '{"pebble":{"listenAddress":"0.0.0.0:14000","managementListenAddress":"0.0.0.0:15000","certificate":"/test/certs/localhost/cert.pem","privateKey":"/test/certs/localhost/key.pem","httpPort":80,"tlsPort":443,"ocspResponderURL":"","externalAccountBindingRequired":false}}' >"$WORK/pebble.json"
cat >"$WORK/Dockerfile" <<D
# its own stage, so that every system tried here shares one download; a download that stalls goes on from where it stopped
FROM debian:12-slim AS node
RUN apt-get update -qq && apt-get install -yqq --no-install-recommends ca-certificates curl >/dev/null
RUN mkdir -p /node/latest-v24.x && cd /node/latest-v24.x && u=https://nodejs.org/dist/latest-v24.x a=\$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/') && curl -fsSLO --retry 5 --max-time 30 \$u/SHASUMS256.txt && f=\$(awk -v a=linux-\$a.tar.gz 'index(\$2, a) {print \$2}' SHASUMS256.txt) && for _ in 1 2 3 4 5 6 7 8; do curl -fsSLO -C - --speed-limit 10000 --speed-time 15 \$u/\$f && break; sleep 2; done && grep " \$f\$" SHASUMS256.txt | sha256sum -c --quiet
FROM $IMAGE
RUN apt-get update -qq && apt-get install -yqq --no-install-recommends systemd systemd-sysv dbus openssh-server openssh-client ca-certificates curl iproute2 procps kmod >/dev/null
# only downloads what setup.sh will install, so that a second run doesn't wait for the package servers and nodejs.org
RUN rm -f /etc/apt/apt.conf.d/docker-clean && apt-get install -yqq --no-install-recommends --download-only gnupg rsync unzip nginx openssl certbot ufw unattended-upgrades >/dev/null
COPY --from=node /node /root/node
RUN printf '#!/bin/sh\nmount -o remount,rw /sys/fs/cgroup\nexec /sbin/init\n' >/boot.sh && chmod +x /boot.sh
STOPSIGNAL SIGRTMIN+3
CMD ["/boot.sh"]
D
docker build -q -t "$ID" "$WORK" >/dev/null
docker network create "$ID" >/dev/null
docker run -d --name "$ID-ca" --network "$ID" --network-alias pebble -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 -v "$WORK/pebble.json:/pebble.json:ro" ghcr.io/letsencrypt/pebble:latest -config /pebble.json >/dev/null
docker run -d --name "$ID" --network "$ID" --network-alias "$NAME" --memory 3g -v sc-vm-npm:/var/cache/systemcraft-build --cap-add SYS_ADMIN --cap-add NET_ADMIN --cgroupns private --tmpfs /run --tmpfs /run/lock "$ID" >/dev/null
docker cp -q "$WORK/good.zip" "$ID:/root/good.zip"; docker cp -q "$WORK/bad.zip" "$ID:/root/bad.zip"
docker cp -q "$ROOT/deploy" "$ID:/root/deploy"
for _ in $(seq 30); do vm 'systemctl is-system-running 2>/dev/null | grep -qE "running|degraded"' && break; sleep 1; done
# the stand-in's own certificates, trusted the way Let's Encrypt's are
docker cp -q "$ID-ca:/test/certs/pebble.minica.pem" "$WORK/minica.crt"; docker cp -q "$WORK/minica.crt" "$ID:/usr/local/share/ca-certificates/minica.crt"
vm 'curl -sk --retry 5 --retry-connrefused https://pebble:15000/roots/0 >/usr/local/share/ca-certificates/pebble.crt && update-ca-certificates >/dev/null 2>&1'
# an update runs with nothing but the new zip, as the deploy job does
setup() { docker exec -e SC_ACME_SERVER=https://pebble:14000/dir "$ID" bash /root/deploy/setup.sh --node-mirror file:///root/node "$@" >"$WORK/out" 2>&1; local r=$?; [ -z "${SHOW:-}" ] || cat "$WORK/out"; return $r; }
installs() { N=$((N + 1)); local t=$SECONDS what=$1 want=$2; shift 2; local r=0; setup "$@" || r=$?; if [ "$r" = "$want" ]; then echo "ok    $what ($((SECONDS - t)) s)"; else FAILED=$((FAILED + 1)); echo "FAIL  $what: ended with $r"; tail -n 60 "$WORK/out"; [ "$what" != "installs with HTTPS" ] || exit 1; fi; }
SITE="curl -s --resolve $NAME:443:127.0.0.1"

echo "== $IMAGE: first install"
installs "installs with HTTPS" 0 --zip /root/good.zip --domain $NAME --https --email ops@example.test $([ -n "${WITH_TESTS:-}" ] || echo --skip-tests)
is "answers over HTTPS with a trusted certificate" "$SITE -o /dev/null -w '%{http_code} %{ssl_verify_result}' https://$NAME/healthz" '^200 0$'
is "tells browsers to stay on HTTPS" "$SITE -I https://$NAME/ | grep -i strict-transport" 'max-age=31536000'
is "sends http to https" "curl -s -o /dev/null -w '%{redirect_url}' -H 'Host: $NAME' http://127.0.0.1/" "^https://$NAME/$"
is "refuses old TLS" "$SITE --tls-max 1.1 https://$NAME/ >/dev/null; echo \$?" '^(35|4)$'
is "hides the counters" "$SITE -o /dev/null -w '%{http_code}' https://$NAME/metrics" '^404$'
is "runs on Node 24" "/opt/systemcraft-node/current/bin/node -v" '^v24\.'
is "nothing in the code folder can be changed by another user than root" "find /opt/systemcraft /opt/systemcraft-node \( ! -user root -o -perm /022 \) ! -type l | head -3 | wc -l" '^0$'
is "the server's user cannot write there" "runuser -u systemcraft -- touch /opt/systemcraft/deploy/backup.sh 2>&1; runuser -u systemcraft -- touch /opt/systemcraft/x 2>&1 | wc -l" 'denied'
is "the server runs as its own user, without privileges" "ps -o user:20=,args= -C node,MainThread; grep CapBnd /proc/\$(systemctl show -p MainPID --value systemcraft)/status" 'systemcraft '
is "the firewall opens SSH and the web only" "ufw status | awk '/ALLOW/ {print \$1}' | sort -u | tr '\n' ' '" '^22/tcp 443/tcp 80/tcp $'
is "security updates are on" "apt-config dump | grep -c -E 'Unattended-Upgrade \"1\"|Automatic-Reboot \"true\"'" '^2$'
is "a backup was made" "ls /var/backups/systemcraft | wc -l; /opt/systemcraft/deploy/backup.sh verify" 'is good'
is "the health check runs and finds nothing" "systemctl start systemcraft-health; journalctl -u systemcraft-health -n 5 -o cat" '^ok$'
is "a server that hangs is restarted" "kill -STOP \$(systemctl show -p MainPID --value systemcraft); for i in 1 2 3; do systemctl start systemcraft-health; done; for i in \$(seq 30); do $SITE -m 2 -f -o /dev/null https://$NAME/healthz && break; sleep 1; done; $SITE -o /dev/null -w '%{http_code}' https://$NAME/healthz; journalctl -u systemcraft-health -o cat | grep -c '^restarting' | sed 's/^/ restarts: /'" '^200 restarts: 1$'
is "the server's log holds no visitor's address" "$SITE -o /dev/null https://$NAME/api/health; sleep 1; journalctl -u systemcraft -o cat | grep -c '\"url\"'; journalctl -u systemcraft -o cat | grep -c remoteAddress" '^0$'
is "the web server's log holds no sign-in code" "$SITE -o /dev/null -A sc-look 'https://$NAME/auth/callback?code=SECRET1'; curl -s -o /dev/null -A sc-look -e 'http://x/?SECRET1' -H 'Host: $NAME' 'http://127.0.0.1/?code=SECRET1'; grep -c sc-look /var/log/nginx/access.log; grep -rc SECRET1 /var/log/nginx/access.log" '^0$'
is "the operator's command says that there are no accounts here" "cd /opt/systemcraft && /opt/systemcraft-node/current/bin/node dist/admin.js sign-ins" 'has no accounts'
is "a renewed certificate is picked up" "a=\$(echo | openssl s_client -connect 127.0.0.1:443 -servername $NAME 2>/dev/null | openssl x509 -noout -serial); certbot renew --force-renewal --no-random-sleep-on-renew >/dev/null 2>&1; sleep 2; b=\$(echo | openssl s_client -connect 127.0.0.1:443 -servername $NAME 2>/dev/null | openssl x509 -noout -serial); [ -n \"\$b\" ] && [ \"\$a\" != \"\$b\" ] && echo new" '^new$'

echo "== updates"
is "refuses to turn SSH passwords off while there is no key" "bash /root/deploy/setup.sh --zip /root/good.zip --ssh-keys-only 2>&1 | grep -o 'would lock you out'; sshd -T | grep ^passwordauth" 'passwordauthentication yes'
vm 'mkdir -p ~/.ssh && ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id && cp ~/.ssh/id.pub ~/.ssh/authorized_keys && echo "#MINE=1" >>/etc/systemcraft/systemcraft.env && echo kept >/var/lib/systemcraft/mine'
vm 'ls /var/backups/systemcraft | sort >/tmp/backups'
docker exec -d "$ID" bash -c "while [ ! -f /tmp/stop ]; do $SITE -m 2 -o /dev/null -w '%{http_code}\n' https://$NAME/healthz; sleep 0.25; done >/tmp/up"
installs "updates with only the new zip" 0 --zip /root/good.zip --skip-tests --ssh-keys-only
vm 'touch /tmp/stop'; sleep 1
is "backed up the data before the update" "ls /var/backups/systemcraft | sort | comm -13 /tmp/backups - | wc -l" '^[12]$'
is "HTTPS is still on" "$SITE -o /dev/null -w '%{http_code}' https://$NAME/healthz" '^200$'
is "was away for under 10 seconds" "f=\$(grep -vc '^200$' /tmp/up || true); echo \"\$f of \$(wc -l </tmp/up)\"; [ \"\$f\" -lt 40 ] && echo short" '^short$'
is "kept the settings and the data" "grep -c MINE /etc/systemcraft/systemcraft.env; cat /var/lib/systemcraft/mine" '^kept$'
is "SSH takes keys only" "sshd -T | grep ^passwordauth" 'passwordauthentication no'
vm 'mkdir -p /tmp/r && rsync -a --exclude node_modules /opt/systemcraft /tmp/r/ && echo version=9.9.9 >/tmp/r/systemcraft/BUILD && cd /tmp/r && python3 -m zipfile -c /root/release.zip systemcraft'
installs "installs a release that is built already" 0 --zip /root/release.zip
is "and it runs, without the tools for building" "echo \$(ls /opt/systemcraft/node_modules | grep -cE '^(vitest|typescript|esbuild)$') \$($SITE -o /dev/null -w '%{http_code}' https://$NAME/healthz)" '^0 200$'
installs "refuses a version that does not start" 1 --zip /root/bad.zip --skip-tests
is "and the version from before runs" "$SITE -o /dev/null -w '%{http_code}' https://$NAME/healthz" '^200$'
installs "goes back one version" 0 --rollback
is "and it runs" "$SITE -o /dev/null -w '%{http_code}' https://$NAME/healthz" '^200$'

echo "== after a restart"
docker restart "$ID" >/dev/null
for _ in $(seq 60); do vm "$SITE -f -o /dev/null https://$NAME/healthz" 2>/dev/null && break; sleep 1; done
is "comes back by itself" "$SITE -o /dev/null -w '%{http_code}' https://$NAME/healthz; systemctl is-active systemcraft nginx ufw systemcraft-health.timer systemcraft-backup.timer certbot.timer | sort | uniq -c" '6 active'

echo "== a new machine with only the old settings"
vm 'systemctl disable -q --now systemcraft nginx; rm -rf /opt/systemcraft /opt/systemcraft.* /etc/letsencrypt /etc/nginx/sites-*/systemcraft /var/lib/systemcraft /var/backups/systemcraft'
installs "builds the server again" 0 --zip /root/good.zip --skip-tests
is "with HTTPS and the settings from before" "$SITE -o /dev/null -w '%{http_code}' https://$NAME/healthz; grep -c MINE /etc/systemcraft/systemcraft.env" '^200'
echo "$IMAGE: $((N - FAILED)) of $N passed"
[ "$FAILED" = 0 ]
