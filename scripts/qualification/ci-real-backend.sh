#!/usr/bin/env bash
# End-to-end real-backend qualification on an isolated Linux runner.
#
# Boots the actual Supabase stack (Postgres/GoTrue/PostgREST/Storage/Edge),
# applies every migration through the real runner, serves the Edge functions
# against the deterministic provider substitute, then runs the acceptance,
# account-isolation and browser suites. No live provider is contacted.
#
# Usage: bash scripts/qualification/ci-real-backend.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

# The CLI is pinned: 2.98.2 is the version used for the recorded qualification
# evidence, and newer CLIs have a Windows host regression in `start` (secret
# copy). Bump deliberately, with a full run.
SUPABASE_CLI_VERSION="${SUPABASE_CLI_VERSION:-2.98.2}"
export SUPABASE_URL="${SUPABASE_URL:-http://127.0.0.1:54321}"
export STUB_URL="${STUB_URL:-http://127.0.0.1:8899}"
export PLAYWRIGHT_PORT="${PLAYWRIGHT_PORT:-4174}"
export QUALIFICATION_ENVIRONMENT=local

log() { printf '\n[ci-real-backend] %s\n' "$*"; }

cleanup() {
  set +e
  if [[ -n "${FUNCTIONS_PID:-}" ]]; then kill "$FUNCTIONS_PID" 2>/dev/null; fi
  if [[ -n "${STUB_PID:-}" ]]; then kill "$STUB_PID" 2>/dev/null; fi
  npx --yes "supabase@${SUPABASE_CLI_VERSION}" stop >/dev/null 2>&1
}
trap cleanup EXIT

log "provider substitute (no outbound network)"
STUB_HOST=0.0.0.0 STUB_ALLOW_NETWORK_BIND=1 \
  node scripts/qualification/stub-provider.mjs > /tmp/stub-provider.log 2>&1 &
STUB_PID=$!
for _ in $(seq 1 100); do
  if curl -fsS "${STUB_URL}/__health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -fsS "${STUB_URL}/__health" >/dev/null

log "Supabase stack + migrations (CLI ${SUPABASE_CLI_VERSION})"
# Optional pre-restored image cache (the workflow restores this path). The
# Supabase registry enforces an anonymous data limit; repeated large pulls fail
# with "Data limit exceeded" even though nothing is wrong with the code.
IMAGE_CACHE="${SUPABASE_IMAGE_CACHE:-/tmp/supabase-images.tar}"
if [[ -f "$IMAGE_CACHE" ]]; then
  log "loading cached Supabase images"
  docker load --input "$IMAGE_CACHE" >/dev/null
fi
# Skip services this qualification does not use: fewer image pulls (Docker Hub
# rate limits are a real CI failure mode) and less resource pressure.
npx --yes "supabase@${SUPABASE_CLI_VERSION}" start \
  -x studio,imgproxy,realtime,storage-api,logflare,vector,supavisor,mailpit,postgres-meta
npx --yes "supabase@${SUPABASE_CLI_VERSION}" db reset --no-seed

if [[ ! -f "$IMAGE_CACHE" ]]; then
  log "caching Supabase images for future runs"
  mapfile -t images < <(docker images --format '{{.Repository}}:{{.Tag}}' \
    | grep -E '^(public\.ecr\.aws/supabase|supabase)/' | sort -u)
  if [[ ${#images[@]} -gt 0 ]]; then
    docker save --output "$IMAGE_CACHE" "${images[@]}" || rm -f "$IMAGE_CACHE"
  fi
fi

STATUS_ENV="$(npx --yes "supabase@${SUPABASE_CLI_VERSION}" status -o env)"
status_value() {
  printf '%s\n' "$STATUS_ENV" \
    | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}\$/\1/p" \
    | head -n 1
}
export SUPABASE_ANON_KEY="$(status_value ANON_KEY)"
export SUPABASE_SERVICE_ROLE_KEY="$(status_value SERVICE_ROLE_KEY)"
if [[ -z "$SUPABASE_ANON_KEY" || -z "$SUPABASE_SERVICE_ROLE_KEY" ]]; then
  echo "could not read local API keys from 'supabase status -o env'" >&2
  printf '%s\n' "$STATUS_ENV" >&2
  exit 1
fi

PROJECT_ID="$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' supabase/config.toml | head -n 1)"
NETWORK="supabase_network_${PROJECT_ID}"
GATEWAY="$(docker network inspect "$NETWORK" -f '{{(index .IPAM.Config 0).Gateway}}')"
if [[ -z "$GATEWAY" ]]; then
  echo "could not resolve the Docker gateway for $NETWORK" >&2
  exit 1
fi
log "Edge runtime reaches the stub at http://${GATEWAY}:8899"

# Non-secret fixture key/ciphertext shared with seed-local.mjs.
# Deliberately NO rate-limit override: qualification must exercise the same
# 20 requests/user/minute default users receive. Suites use separate disposable
# identities; the dedicated rate-limit probe verifies the control itself.
cat > supabase/functions/.env <<EOF
PRISMATIX_QUAL_PROVIDER_BASE_URL=http://${GATEWAY}:8899
BYOK_ENCRYPTION_KEY=MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=
ALLOWED_ORIGIN=http://127.0.0.1:${PLAYWRIGHT_PORT}
ENABLE_ANTHROPIC=false
ENABLE_OPENAI=true
ENABLE_GOOGLE=false
ENABLE_OPENCODE=true
ENABLE_OPENCODE_GO=true
ENABLE_NVIDIA=false
ENABLE_DEEPINFRA=false
EOF

log "Edge functions"
npx --yes "supabase@${SUPABASE_CLI_VERSION}" functions serve \
  --env-file supabase/functions/.env > /tmp/functions-serve.log 2>&1 &
FUNCTIONS_PID=$!
# The pre-existing gateway can return 200 once before functions serve replaces
# its worker. Require consecutive successes from a live startup process and
# keep confirmation probes inside the retry window.
stable=0
code=000
deadline=$((SECONDS + 180))
while (( SECONDS < deadline )); do
  if ! kill -0 "$FUNCTIONS_PID" 2>/dev/null; then break; fi
  code="$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' -X OPTIONS "${SUPABASE_URL}/functions/v1/router")" || code=000
  if [[ "$code" == "200" ]]; then
    stable=$((stable + 1))
    if (( stable >= 3 )); then break; fi
  else
    stable=0
  fi
  sleep 1
done
if (( stable < 3 )) || ! kill -0 "$FUNCTIONS_PID" 2>/dev/null; then
  echo "router did not become ready (HTTP $code, $stable consecutive successes)" >&2
  tail -n 50 /tmp/functions-serve.log >&2 || true
  exit 1
fi

log "seed disposable identities"
node scripts/qualification/seed-local.mjs > /tmp/seed.log

log "OpenAI-only BYOK acceptance gate"
node scripts/qualification/byok-openai.mjs
node scripts/qualification/byok-opencode.mjs
node scripts/qualification/byok-catalog.mjs
node scripts/qualification/byok-policy.mjs

log "API acceptance gate (assertions, not diagnostics)"
node scripts/qualification/smoke-router.mjs

log "production-equivalent rate limit"
node scripts/qualification/rate-limit-check.mjs

log "account isolation"
node scripts/qualification/isolation-check.mjs

log "real-backend browser journeys"
npx playwright install --with-deps chromium
VITE_PX08_COMPARE_DURABILITY=true node scripts/qualification/run-real-e2e.mjs

log "real-backend qualification passed"
