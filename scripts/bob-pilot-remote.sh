#!/usr/bin/env bash
set -euo pipefail
umask 077
export WRANGLER_SEND_METRICS=false WRANGLER_LOG=error
[[ ! -e .dev.vars && ! -e wrangler.bob-pilot.toml ]]
[[ "${BOB_PILOT_TOKEN:-}" =~ ^[0-9]+:[a-zA-Z0-9_-]+$ && "${STAGING_D1_ID:-}" =~ ^[a-f0-9-]{36}$ ]]
actual=$(printf '%s' "$STAGING_D1_ID" | sha256sum | cut -d' ' -f1)
[[ "$actual" == 0e698500cc4ac07218b2b094dcc08664c6fdfc908ffbd3ce1396615f273194c2 ]] || { echo 'stopped: unexpected D1 binding'; exit 2; }
key=$(openssl rand -hex 32)
echo "::add-mask::$key"
tmp=$(mktemp -d)
pid=
cleanup(){
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  rm -f .dev.vars wrangler.bob-pilot.toml
  rm -rf "$tmp"
}
trap cleanup EXIT
printf 'BOB_PILOT_TOKEN=%s\nLOCAL_PILOT_KEY=%s\n' "$BOB_PILOT_TOKEN" "$key" > .dev.vars
unset BOB_PILOT_TOKEN
cat >wrangler.bob-pilot.toml <<CONFIG
name = "robotcyb-bob-pilot-local"
main = "scripts/bob-pilot-workerd.mjs"
compatibility_date = "2026-12-10"
workers_dev = false

[[d1_databases]]
binding = "DB"
database_name = "robotcyb-zero-staging"
database_id = "$STAGING_D1_ID"
remote = true
CONFIG
export NO_COLOR=1
npx --yes wrangler@4.176.0 dev --config wrangler.bob-pilot.toml --ip 127.0.0.1 --port 8799 >"$tmp/workerd.log" 2>&1 &
pid=$!
ready=
for ((i=0;i<60;i++)); do
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
  if curl --silent --fail --max-time 10 -H "X-BOB-Pilot-Key: $key" http://127.0.0.1:8799/health >"$tmp/health" 2>/dev/null; then
    if grep -qx 'staging schema verified' "$tmp/health"; then ready=yes; break; fi
  fi
  sleep 2
done
if [[ "$ready" != yes ]]; then
  echo 'stopped before send: staging remote D1 binding unavailable'
  if grep -Eiq '403|unauthorized|authentication|permission' "$tmp/workerd.log"; then echo 'Cloudflare reported an authorization error'; fi
  exit 2
fi
status=$(curl --silent --show-error --max-time 50 --output "$tmp/result" --write-out '%{http_code}' \
  -X POST -H "X-BOB-Pilot-Key: $key" http://127.0.0.1:8799/run) || { echo 'local job response unknown; reconcile, do not repeat'; exit 2; }
grep -E '^(READY|stopped|already attempted|one send confirmed)' "$tmp/result" || true
[[ "$status" == 200 ]] && grep -q '^READY:' "$tmp/result"
