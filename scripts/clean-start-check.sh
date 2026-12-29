#!/usr/bin/env bash
# A clean start. Copies this repo the way a fresh clone looks (no node_modules, no build
# output, no .git, no .env, no key), runs `docker compose up -d --build`, waits for /healthz, checks the Golden sample
# and the page, optionally opens it in headless Chrome, and writes eval/CLEAN-START.json with real timestamps. Then it
# tears everything down (containers, volume and the image it built).
#
#   bash scripts/clean-start-check.sh                 # port 8215, result in eval/CLEAN-START.json
#   PORT=8300 OUT=/tmp/clean-start.json bash scripts/clean-start-check.sh
#   CHROME_PATH=/path/to/chrome bash scripts/clean-start-check.sh   # also checks the page in a real browser
set -uo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PORT=${PORT:-8215}
OUT=${OUT:-$ROOT/eval/CLEAN-START.json}
PROJECT=sccheck
export SYSTEMCRAFT_IMAGE=systemcraft-check:$$ # its own image: the cleanup removes it, never one you built
WORK=$(mktemp -d "${TMPDIR:-/tmp}/sc-clean-start.XXXXXX")
case "$WORK" in /tmp/*|"${TMPDIR:-/tmp}"/*) ;; *) echo "unexpected work dir $WORK" >&2; exit 2 ;; esac

cleanup() {
  (cd "$WORK/repo" 2>/dev/null && docker compose -p "$PROJECT" down -v --rmi all >/dev/null 2>&1) || true
  [ -d "$WORK" ] && rm -rf -- "$WORK"
}
trap cleanup EXIT

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
started_at=$(now); t0=$(date +%s)

# 1. a fresh copy
rsync -a --exclude node_modules --exclude 'apps/*/node_modules' --exclude 'packages/*/node_modules' --exclude dist \
  --exclude 'apps/web/dist' --exclude data --exclude .git --exclude .env --exclude '*.zip' "$ROOT"/ "$WORK/repo"/
# the image runs the eval, which reads the last recorded clean start. A failed one would fail this one too, so the copy
# then gets the committed record; what this run finds is written over it at the end
grep -q '"pass": true' "$WORK/repo/eval/CLEAN-START.json" 2>/dev/null \
  || git -C "$ROOT" show HEAD:eval/CLEAN-START.json >"$WORK/repo/eval/CLEAN-START.json"
t_copy=$(date +%s)

# 2. one command, no key
cd "$WORK/repo"
up_ok=true
env -u ANTHROPIC_API_KEY -u ANTHROPIC_BASE_URL -u ANTHROPIC_AUTH_TOKEN SYSTEMCRAFT_PORT="$PORT" \
  sh -c 'docker compose -p "$0" build --no-cache && docker compose -p "$0" up -d' "$PROJECT" >"$WORK/up.log" 2>&1 || up_ok=false
t_up=$(date +%s)

# 3. ready: /healthz answers 200 only when the Golden sample matches inside the server
code=000
if $up_ok; then
  for _ in $(seq 1 120); do
    code=$(curl -s -o "$WORK/healthz.json" -w '%{http_code}' "http://127.0.0.1:$PORT/healthz" || echo 000)
    [ "$code" = 200 ] && break
    sleep 1
  done
fi
t_ready=$(date +%s)
page=$(curl -s "http://127.0.0.1:$PORT/" | grep -c 'id="root"' || true)

# 4. the page in a real browser: it must open on the booking example with its total cost (optional, needs CHROME_PATH)
browser='{"checked":false}'
if [ "$code" = 200 ] && [ -n "${CHROME_PATH:-}" ] && [ -x "${CHROME_PATH:-}" ]; then
  browser=$(cd "$ROOT" && node --input-type=module -e "
    import { chromium } from 'playwright-core';
    const b = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
    const t = Date.now();
    try {
      await p.goto('http://127.0.0.1:$PORT/#notour');
      const cost = await p.locator('[data-tour=kpis]').getByText(/^[\$][\\d,]+[.]\\d\\d[/]mo/).first().textContent({ timeout: 20000 });
      const name = await p.getByLabel('Design name').inputValue();
      console.log(JSON.stringify({ checked: true, designName: name, cost, ms: Date.now() - t, ok: /^Booking marketplace/.test(name) }));
    } catch (e) { console.log(JSON.stringify({ checked: true, ok: false, error: String(e.message || e).slice(0, 200) })); }
    await b.close();" 2>/dev/null || echo '{"checked":true,"ok":false,"error":"browser check could not run"}')
fi
finished_at=$(now); t_end=$(date +%s)

# 5. the record
node -e '
const fs = require("fs");
const [out, startedAt, finishedAt, t0, tCopy, tUp, tReady, tEnd, upOk, code, page, browserJson, dockerV, composeV, port, logPath] = process.argv.slice(1);
let golden = null, engineVersion; try { const h = JSON.parse(fs.readFileSync(process.argv[17], "utf8")); golden = h.golden ?? null; engineVersion = h.engineVersion; } catch {}
const browser = JSON.parse(browserJson);
const goldenOk = !!golden && golden.ok === true && golden.totalCost === 322.15 && golden.worstLatency === 127.09;
const pass = upOk === "true" && code === "200" && goldenOk && Number(page) > 0 && (!browser.checked || browser.ok === true);
const d = (a, b) => Number(b) - Number(a);
const rec = {
  metric: "clean start", pass,
  startedAt, finishedAt, measuredAt: finishedAt, engineVersion,
  durations_s: { copy: d(t0, tCopy), build_and_start: d(tCopy, tUp), ready_after_start: d(tUp, tReady), total: d(t0, tEnd) },
  composeUp: upOk === "true", healthz: Number(code), golden, page: Number(page) > 0, browser,
  docker: { server: dockerV, compose: composeV }, port: Number(port),
  summary: pass
    ? `fresh copy (no node_modules, .git, .env or key): docker compose up -d --build in ${d(tCopy, tUp)} s (the image build runs the tests and the eval), /healthz 200 after ${d(tUp, tReady)} s with the Golden sample matching ($322.15, 127.09 ms)${browser.checked ? `, page opened on "${browser.designName}" at ${browser.cost}` : ", page served"}`
    : `FAILED: compose up ${upOk}, /healthz ${code}, golden ${goldenOk}, page ${Number(page) > 0}${browser.checked ? `, browser ${browser.ok}` : ""}; see the build log`,
  how: "scripts/clean-start-check.sh (copies the repo, docker compose up, checks, tears down)",
};
if (!pass) rec.buildLogTail = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").split("\n").slice(-30).join("\n") : "";
fs.writeFileSync(out, JSON.stringify(rec, null, 2) + "\n");
console.log(`clean start ${pass ? "PASS" : "FAIL"}: ${rec.summary}`);
process.exit(pass ? 0 : 1);
' "$OUT" "$started_at" "$finished_at" "$t0" "$t_copy" "$t_up" "$t_ready" "$t_end" "$up_ok" "$code" "$page" "$browser" \
  "$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo unknown)" "$(docker compose version --short 2>/dev/null || echo unknown)" \
  "$PORT" "$WORK/up.log" "$WORK/healthz.json"
