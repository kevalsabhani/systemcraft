#!/usr/bin/env bash
# How a cache's latency climbs with its load. Needs Docker. About 3 minutes.
#   bash eval/bench/cache-latency-bench.sh                       Valkey here, capped at 2 vCPU and 3 GB
#   CACHE_HOST=my.cache.amazonaws.com bash …                     a real one: run it on a machine in the same zone
#     (CACHE_PORT=6379, CACHE_TLS=1 if it needs TLS)
# First the highest rate it reaches, then its latency at shares of that rate. 90% reads, 2 KB values.
set -euo pipefail
SECONDS_EACH=${SECONDS_EACH:-15}
IMAGE=redislabs/memtier_benchmark:latest
docker pull -q "$IMAGE" >/dev/null
if [ -z "${CACHE_HOST:-}" ]; then
  CACHE_HOST=127.0.0.1 CACHE_PORT=56380
  docker run -d --rm --name scbench-cache --cpus=2 --memory=3g -p 127.0.0.1:$CACHE_PORT:6379 valkey/valkey:8 >/dev/null
  trap 'docker stop scbench-cache >/dev/null' EXIT
  sleep 2
fi
THREADS=4 CLIENTS=25
run() { # extra options → "ops average p50 p99" from memtier's Totals line
  docker run --rm --network host "$IMAGE" -s "$CACHE_HOST" -p "${CACHE_PORT:-6379}" ${CACHE_TLS:+--tls --tls-skip-verify} -t $THREADS -c $CLIENTS \
    --ratio 1:9 -d 2048 --key-maximum 100000 --test-time "$SECONDS_EACH" --hide-histogram --print-percentiles 50,95,99 "$@" 2>/dev/null | awk '/^Totals/ { print $2, $5, $6, $7, $8 }'
}
docker run --rm --network host "$IMAGE" -s "$CACHE_HOST" -p "${CACHE_PORT:-6379}" ${CACHE_TLS:+--tls --tls-skip-verify} -t $THREADS -c $CLIENTS --ratio 1:0 -d 2048 --key-maximum 100000 --key-pattern P:P -n allkeys --hide-histogram >/dev/null 2>&1
read -r max _ < <(run)
echo "MAX ${max%.*} requests a second ($(nproc) vCPU on the machine that sends them: if its CPU is full, this is its limit and not the cache's)"
echo "load% requests/s average_ms p50_ms p95_ms p99_ms"
for pct in 20 40 60 70 80 90; do
  each=$(awk -v m="$max" -v p=$pct -v c=$((THREADS * CLIENTS)) 'BEGIN { r = int(m * p / 100 / c); print (r < 1 ? 1 : r) }')
  echo "$pct $(run --rate-limiting="$each")"
done
