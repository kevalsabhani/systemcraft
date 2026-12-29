#!/usr/bin/env bash
# SystemCraft reliability benchmark: does a real database behave like the engine's model?
# Needs Docker and ~1 GB free disk; takes about 10 minutes. Results go to ~/scbench/run.log. See docs/RELIABILITY.md.
# Postgres 16 capped at 2 vCPU / 4 GB (the chart's sql.small shape), Redis 7 capped at 2 vCPU.
# 1) closed-loop max throughput  2) open-loop (Poisson, pgbench -R) latency sweep at 5..95% of max.
# A real database instead of the container:  DB_URL=postgres://user:password@host:5432/postgres bash …
# Run it on a machine in the same zone, and on a database that holds nothing: it creates tables. Redis is then skipped.
set -euo pipefail
OUT=$HOME/scbench; rm -rf "$OUT"; mkdir -p "$OUT/logs"; cd "$OUT"
exec > >(tee "$OUT/run.log") 2>&1
docker rm -f scbench-pg scbench-redis >/dev/null 2>&1 || true
docker pull -q postgres:16 >/dev/null
if [ -z "${DB_URL:-}" ]; then
docker pull -q redis:7 >/dev/null
docker run -d --name scbench-pg --cpus=2 --memory=4g -e POSTGRES_PASSWORD=bench -p 127.0.0.1:55432:5432 \
  postgres:16 -c shared_buffers=1GB -c max_connections=300 >/dev/null
until docker exec scbench-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; sleep 3
DB_URL=postgres://postgres:bench@127.0.0.1:55432/postgres; HERE=1
fi
# the address goes in the environment: arguments show in the process list
export DB_URL
pgb() { docker run --rm --network host -e DB_URL -v "$OUT/logs:/logs" postgres:16 bash -c 'exec pgbench "$@" "$DB_URL"' pgbench "$@"; }
pgb -i -s 20 -q >/dev/null 2>&1
echo "host: $(nproc) vCPU, database: $([ -n "${HERE:-}" ] && echo "container, 2 vCPU / 4 GB" || echo "the one in DB_URL"), scale 20 (~2M accounts, fits in memory)"

tps() { grep -oE 'tps = [0-9.]+' | head -1 | awk '{print $3}'; }
lat() { grep -oE 'latency average = [0-9.]+' | awk '{print $4}'; }

for mode in read write; do
  flag=$([ "$mode" = read ] && echo "-S" || echo "-N")
  max=$(pgb $flag -M prepared -c 32 -j 8 -T 25 2>/dev/null | tps)
  echo "MAX $mode $max"
  for rho in 0.05 0.2 0.4 0.6 0.7 0.8 0.9 0.95; do
    rate=$(awk -v m="$max" -v r="$rho" 'BEGIN{printf "%d", m*r}')
    pre="/logs/${mode}_${rho}"
    out=$(pgb $flag -M prepared -c 64 -j 8 -T 25 -R "$rate" --log --log-prefix="$pre" 2>/dev/null)
    achieved=$(echo "$out" | tps); avg=$(echo "$out" | lat)
    echo "SWEEP $mode rho=$rho target=$rate achieved=$achieved avg_ms=$avg"
  done
done

# per-request response time = execution time + schedule lag (open loop), percentiles from the transaction logs
python3 - "$OUT/logs" <<'PY' >> "$OUT/run.log"
import glob, os, sys, statistics as st
d = sys.argv[1]
import re
from collections import defaultdict
groups = defaultdict(list)
for p in glob.glob(f"{d}/*"):
    # pgbench names its logs <prefix>.<pid> and <prefix>.<pid>.<thread>; the prefix itself holds a dot (read_0.05)
    m = re.match(r"^((?:read|write)_[0-9]+(?:\.[0-9]+)?)\.\d+(?:\.\d+)?$", os.path.basename(p))
    if m: groups[m.group(1)].append(p)
for f0 in sorted(groups):
    xs = []
    for p in groups[f0]:
        for line in open(p):
            c = line.split()
            if len(c) >= 7: xs.append((int(c[2]) + int(c[6])) / 1000.0)
            elif len(c) >= 6: xs.append(int(c[2]) / 1000.0)
    xs.sort(); n = len(xs)
    q = lambda p: xs[min(n - 1, int(p * n))]
    print(f"PCT {f0} n={n} mean={st.fmean(xs):.3f} p50={q(.5):.3f} p95={q(.95):.3f} p99={q(.99):.3f}")
PY
grep PCT "$OUT/run.log"

if [ -z "${HERE:-}" ]; then rm -rf "$OUT/logs"; echo DONE; exit 0; fi
docker run -d --name scbench-redis --cpus=2 --memory=3g -p 127.0.0.1:56379:6379 redis:7 >/dev/null; sleep 2
for c in 50; do
  docker run --rm --network host redis:7 redis-benchmark -h 127.0.0.1 -p 56379 -t get,set -n 400000 -c $c -d 2048 -q 2>/dev/null | tr '\r' '\n' | grep -E 'GET|SET' | tail -4 | sed "s/^/REDIS c=$c /"
done
docker rm -f scbench-pg scbench-redis >/dev/null
rm -rf "$OUT/logs"
echo DONE
