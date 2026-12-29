#!/usr/bin/env bash
# Checks SystemCraft every minute (systemcraft-health.timer) and reports when something breaks and when it recovers.
#   - /healthz answers and the Golden sample still gives its known result
#   - server errors: fewer than 5% of requests, once there are 20 or more since the last check
#   - AI calls: fewer than half fail, once there are 4 or more since the last check
#   - a server that has not answered three times in a row is restarted, when RESTART_UNIT names its service
#   - at least 10% of the data disk is free, and the newest backup is under 26 hours old, as is the last copy of one
#     on another machine when BACKUP_COPY_TO is set
#
# Settings (/etc/systemcraft/alerts.env):
#   ALERT_WEBHOOK_URL=https://…   gets {"text": "…"} (Slack, Teams and Mattermost accept this). Without it, problems
#                                 are only in the journal: journalctl -u systemcraft-health
set -uo pipefail
URL=${HEALTH_URL:-http://127.0.0.1:8080}
STATE_DIR=${STATE_DIR:-/var/lib/systemcraft-health}
DATA_DIR=${DATA_DIR:-/var/lib/systemcraft}
BACKUP_DIR=${BACKUP_DIR:-/var/backups/systemcraft}
MIN_FREE_PCT=${MIN_FREE_PCT:-10}
mkdir -p "$STATE_DIR"
problems=()

code=$(curl -s -m 10 -o "$STATE_DIR/healthz" -w '%{http_code}' "$URL/healthz") || code=000
silent=0
if [ "$code" = 000 ]; then
  problems+=("The server does not answer.")
  silent=$(($(cat "$STATE_DIR/silent" 2>/dev/null || echo 0) + 1))
  # systemd restarts a server that has ended, but cannot see that one hangs
  if [ -n "${RESTART_UNIT:-}" ] && [ "$silent" -ge 3 ] && systemctl is-active --quiet "$RESTART_UNIT"; then echo "restarting $RESTART_UNIT"; systemctl restart "$RESTART_UNIT"; silent=0; fi
elif [ "$code" != 200 ]; then problems+=("The health check fails (HTTP $code): the engine no longer gives the known result for the Golden sample."); fi
echo "$silent" > "$STATE_DIR/silent"

if m=$(curl -sf -m 10 "$URL/metrics"); then
  total() { awk -v n="$1" 'index($1, n) == 1 { s += $2 } END { printf "%d", s }' <<<"$m"; }
  now=("$(total 'systemcraft_http_requests_total')" "$(total 'systemcraft_http_requests_total{status="5xx"')" "$(total 'systemcraft_llm_calls_total')" "$(total 'systemcraft_llm_calls_total{outcome="error"')")
  read -r -a was < "$STATE_DIR/counters" 2>/dev/null || was=(0 0 0 0)
  # a restart sets the counters back to zero
  [ "${now[0]}" -ge "${was[0]:-0}" ] || was=(0 0 0 0)
  echo "${now[*]}" > "$STATE_DIR/counters"
  req=$((now[0] - was[0])) bad=$((now[1] - was[1])) ai=$((now[2] - was[2])) aibad=$((now[3] - was[3]))
  [ "$req" -ge 20 ] && [ $((bad * 100)) -ge $((req * 5)) ] && problems+=("Server errors: $bad of the last $req requests failed.")
  [ "$ai" -ge 4 ] && [ $((aibad * 2)) -ge "$ai" ] && problems+=("AI errors: $aibad of the last $ai calls to the AI provider failed.")
fi

free=$((100 - $(df --output=pcent "$DATA_DIR" 2>/dev/null | tail -n1 | tr -dc 0-9 || echo 0)))
[ "$free" -lt "$MIN_FREE_PCT" ] && problems+=("The disk is nearly full: $free% free.")
if [ -d "$BACKUP_DIR" ] && [ -z "$(find "$BACKUP_DIR" -maxdepth 1 -name 'systemcraft-*.tar.gz*' -mmin -1560 -print -quit)" ]; then problems+=("There is no backup from the last 26 hours."); fi
if [ -n "$(find "$BACKUP_DIR" -maxdepth 1 -name .copied -mmin +1560 -print -quit 2>/dev/null)" ]; then problems+=("No backup was copied to the other machine in the last 26 hours."); fi

text=$(printf '%s ' "${problems[@]:-}"); text=${text% }
# counts change every minute, so the kind of problem decides whether this is news
kind=$(tr -d '0-9' <<<"$text")
last=$(cat "$STATE_DIR/last" 2>/dev/null || true)
printf '%s' "$kind" > "$STATE_DIR/last"
[ -n "$text" ] && echo "PROBLEM: $text" || echo "ok"
if [ "$kind" != "$last" ]; then
  if [ -n "$text" ]; then msg="SystemCraft on $(hostname): $text"; else msg="SystemCraft on $(hostname): working again."; fi
  if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
    body=$(printf '%s' "$msg" | sed 's/\\/\\\\/g; s/"/\\"/g')
    # if the alert cannot be sent, forget the state so that the next run sends it
    curl -sf -m 10 -H 'content-type: application/json' --data-binary "{\"text\":\"$body\"}" "$ALERT_WEBHOOK_URL" >/dev/null || { echo "could not send the alert"; rm -f "$STATE_DIR/last"; }
  fi
fi
[ -z "$text" ]
