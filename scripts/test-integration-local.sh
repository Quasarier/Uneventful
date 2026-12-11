#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

NODE_BIN="$(command -v node || command -v node.exe || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Node.js is required to check workflow references and generate test credentials." >&2
  exit 1
fi
"$NODE_BIN" scripts/check-workflow-references.mjs

if command -v node >/dev/null 2>&1 && command -v corepack >/dev/null 2>&1; then
  PNPM_MODE="native"
elif command -v corepack.cmd >/dev/null 2>&1 && command -v cmd.exe >/dev/null 2>&1; then
  PNPM_MODE="windows"
else
  echo "Corepack is required to run the repository's pinned pnpm version." >&2
  exit 1
fi

RUN_ID="$(date +%s)-$$"
POSTGRES_CONTAINER="uneventful-it-postgres-$RUN_ID"
REDIS_CONTAINER="uneventful-it-redis-$RUN_ID"
OBJECT_STORAGE_CONTAINER="uneventful-it-object-storage-$RUN_ID"
INTEGRATION_RESULTS="$(mktemp)"
PLAYWRIGHT_RESULTS="$(mktemp)"
LICENSE_RESULTS="$(mktemp)"
PLAYWRIGHT_ARGS=()
ZAP_TEMP_DIR=''
ZAP_REPORT_DIR=''
ZAP_API_PID=''
ZAP_WEB_PID=''

if [ -n "${PLAYWRIGHT_WORKERS:-}" ]; then
  if ! [[ "$PLAYWRIGHT_WORKERS" =~ ^[1-9][0-9]*$ ]]; then
    echo "PLAYWRIGHT_WORKERS must be a positive integer." >&2
    exit 1
  fi
  PLAYWRIGHT_ARGS+=(--workers="$PLAYWRIGHT_WORKERS")
fi

if [ -n "${PLAYWRIGHT_REPEAT_EACH:-}" ]; then
  if ! [[ "$PLAYWRIGHT_REPEAT_EACH" =~ ^[1-9][0-9]*$ ]]; then
    echo "PLAYWRIGHT_REPEAT_EACH must be a positive integer." >&2
    exit 1
  fi
  PLAYWRIGHT_ARGS+=(--repeat-each="$PLAYWRIGHT_REPEAT_EACH")
fi

cleanup() {
  status=$?
  trap - EXIT INT TERM
  stop_zap_servers
  rm -f "$INTEGRATION_RESULTS" "$PLAYWRIGHT_RESULTS" "$LICENSE_RESULTS"
  if [ -n "$ZAP_TEMP_DIR" ]; then
    rm -f "$ZAP_TEMP_DIR/api.log" "$ZAP_TEMP_DIR/web.log"
    if [ -n "$ZAP_REPORT_DIR" ]; then
      rm -f \
        "$ZAP_REPORT_DIR/openapi-zap.yaml" \
        "$ZAP_REPORT_DIR/zap-api-report.json" \
        "$ZAP_REPORT_DIR/zap-baseline-report.json"
      rmdir "$ZAP_REPORT_DIR" 2>/dev/null || true
    fi
    rmdir "$ZAP_TEMP_DIR" 2>/dev/null || true
  fi
  docker rm --force "$OBJECT_STORAGE_CONTAINER" >/dev/null 2>&1 || true
  docker rm --force "$POSTGRES_CONTAINER" >/dev/null 2>&1 || true
  docker rm --force "$REDIS_CONTAINER" >/dev/null 2>&1 || true
  exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'status=$?; printf "Integration runner failed at line %s (exit %s).\n" "$LINENO" "$status" >&2; exit "$status"' ERR

validate_local_url() {
  local variable_name="$1"
  local value="$2"

  "$NODE_BIN" - "$variable_name" "$value" <<'NODE'
const [name, value] = process.argv.slice(2);
let parsed;

try {
  parsed = new URL(value);
} catch {
  console.error(`${name} must be a valid URL.`);
  process.exit(1);
}

const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
if (!['localhost', '127.0.0.1', '::1'].includes(hostname)) {
  console.error(`${name} must target localhost, 127.0.0.1, or ::1.`);
  process.exit(1);
}
NODE
}

run_pnpm() {
  if [ "$PNPM_MODE" = "native" ]; then
    corepack pnpm "$@"
  else
    export WSLENV="${WSLENV:+$WSLENV:}DATABASE_URL:MIGRATION_DATABASE_URL:SHADOW_DATABASE_URL:REDIS_URL:TEST_DATABASE_URL:TEST_MIGRATION_DATABASE_URL:TEST_REDIS_URL:OBJECT_STORAGE_ENDPOINT:AWS_ACCESS_KEY_ID:AWS_SECRET_ACCESS_KEY:PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64:NODE_ENV"
    cmd.exe /d /s /c "corepack pnpm $*"
  fi
}

run_ci_seed() {
  if [ "$PNPM_MODE" = "native" ]; then
    env \
      -u REDIS_URL \
      -u TEST_DATABASE_URL \
      -u TEST_MIGRATION_DATABASE_URL \
      -u TEST_REDIS_URL \
      -u SHADOW_DATABASE_URL \
      -u OBJECT_STORAGE_ENDPOINT \
      -u AWS_ACCESS_KEY_ID \
      -u AWS_SECRET_ACCESS_KEY \
      -u PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64 \
      -u UNEVENTFUL_MIGRATOR_DB_PASSWORD \
      -u UNEVENTFUL_APP_DB_PASSWORD \
      CI=true \
      DATABASE_URL="$DATABASE_URL" \
      MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" \
      NODE_ENV=test \
      corepack pnpm --filter @uneventful/api db:seed
  else
    CI=true \
      DATABASE_URL="$DATABASE_URL" \
      MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" \
      NODE_ENV=test \
      run_pnpm --filter @uneventful/api db:seed
  fi
}

stop_zap_servers() {
  for process_id in "$ZAP_API_PID" "$ZAP_WEB_PID"; do
    if [ -n "$process_id" ]; then
      kill "$process_id" 2>/dev/null || true
      wait "$process_id" 2>/dev/null || true
    fi
  done
  ZAP_API_PID=''
  ZAP_WEB_PID=''
}

run_local_zap_scans() {
  local api_secret
  local zap_image
  local zap_temp_mount
  local api_ready=0
  local web_ready=0

  ZAP_TEMP_DIR="$(mktemp -d)"
  ZAP_REPORT_DIR="$ZAP_TEMP_DIR/zap-work"
  mkdir -p "$ZAP_REPORT_DIR"
  chmod 0777 "$ZAP_REPORT_DIR"
  api_secret="$("$NODE_BIN" -p "require('node:crypto').randomBytes(32).toString('base64url')")"
  zap_image='ghcr.io/zaproxy/zaproxy@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af'
  if command -v cygpath >/dev/null 2>&1; then
    zap_temp_mount="$(cygpath -m "$ZAP_REPORT_DIR")"
  else
    zap_temp_mount="$ZAP_REPORT_DIR"
  fi

  echo "Starting the E2E API for the local ZAP scans..."
  (
    cd "$REPO_ROOT/apps/api"
    # Active ZAP requests should reach validation, not exhaust the shared IP limit.
    exec env \
      E2E_TEST_AUTH_BYPASS=1 \
      E2E_TEST_AUTH_BYPASS_SECRET="$api_secret" \
      ANONYMOUS_RATE_LIMIT_PER_MINUTE=10000 \
      CAMPUS_TIME_ZONE=America/New_York \
      NODE_ENV=test \
      PORT=3001 \
      WEB_ORIGIN=http://localhost:3000 \
      "$NODE_BIN" --import tsx test/e2e/server.ts
  ) >"$ZAP_TEMP_DIR/api.log" 2>&1 &
  ZAP_API_PID=$!
  for ((attempt = 0; attempt < 60; attempt++)); do
    if ! kill -0 "$ZAP_API_PID" 2>/dev/null; then
      break
    fi
    if curl --fail --silent http://127.0.0.1:3001/api/v1/health/ready >/dev/null; then
      api_ready=1
      break
    fi
    sleep 2
  done
  if [ "$api_ready" != "1" ]; then
    cat "$ZAP_TEMP_DIR/api.log" >&2
    echo "The E2E API did not become ready for the local ZAP scan." >&2
    return 1
  fi
  metrics_status="$(
    curl --silent --output /dev/null --write-out '%{http_code}' \
      http://127.0.0.1:3001/api/v1/metrics
  )"
  if [ "$metrics_status" != "404" ]; then
    cat "$ZAP_TEMP_DIR/api.log" >&2
    echo "Unauthenticated /api/v1/metrics returned HTTP $metrics_status instead of a masked 404." >&2
    return 1
  fi
  echo "Unauthenticated /api/v1/metrics returned the masked 404."

  echo "Starting the built web app for the local ZAP baseline scan..."
  (
    cd "$REPO_ROOT/apps/web"
    exec env \
      NODE_ENV=production \
      NEXT_PUBLIC_WEB_ORIGIN=http://localhost:3000 \
      NEXT_PUBLIC_API_BASE_URL=http://localhost:3001/api/v1 \
      "$NODE_BIN" node_modules/next/dist/bin/next start --hostname 0.0.0.0
  ) >"$ZAP_TEMP_DIR/web.log" 2>&1 &
  ZAP_WEB_PID=$!
  for ((attempt = 0; attempt < 60; attempt++)); do
    if ! kill -0 "$ZAP_WEB_PID" 2>/dev/null; then
      break
    fi
    if curl --fail --silent http://127.0.0.1:3000/login >/dev/null; then
      web_ready=1
      break
    fi
    sleep 2
  done
  if [ "$web_ready" != "1" ]; then
    cat "$ZAP_TEMP_DIR/web.log" >&2
    echo "The web app did not become ready for the local ZAP baseline scan." >&2
    return 1
  fi

  "$NODE_BIN" scripts/check-zap-findings.mjs --prepare-openapi \
    "$REPO_ROOT/apps/api/openapi.yaml" \
    "$ZAP_REPORT_DIR/openapi-zap.yaml" \
    "http://host.docker.internal:3001/api/v1"

  echo "Running the blocking OWASP ZAP API scan locally..."
  MSYS_NO_PATHCONV=1 docker run --rm \
    --add-host host.docker.internal:host-gateway \
    -v "$zap_temp_mount:/zap/wrk:rw" \
    -w /zap/wrk \
    --user 1000:1000 \
    "$zap_image" \
    zap-api-scan.py \
      -t /zap/wrk/openapi-zap.yaml \
      -f openapi \
      -I \
      -J /zap/wrk/zap-api-report.json
  node scripts/check-zap-findings.mjs "$ZAP_REPORT_DIR/zap-api-report.json"

  echo "Running the blocking OWASP ZAP baseline scan locally..."
  MSYS_NO_PATHCONV=1 docker run --rm \
    --add-host host.docker.internal:host-gateway \
    -v "$zap_temp_mount:/zap/wrk:rw" \
    -w /zap/wrk \
    --user 1000:1000 \
    "$zap_image" \
    zap-baseline.py \
      -t http://host.docker.internal:3000/login \
      -I \
      -J zap-baseline-report.json
  node scripts/check-zap-findings.mjs "$ZAP_REPORT_DIR/zap-baseline-report.json"

  stop_zap_servers
}

for url_name in \
  DATABASE_URL \
  MIGRATION_DATABASE_URL \
  SHADOW_DATABASE_URL \
  REDIS_URL \
  TEST_DATABASE_URL \
  TEST_MIGRATION_DATABASE_URL \
  TEST_REDIS_URL \
  OBJECT_STORAGE_ENDPOINT
do
  if [ -n "$(printenv "$url_name" 2>/dev/null || true)" ]; then
    validate_local_url "$url_name" "$(printenv "$url_name")"
  fi
done

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required to run the local integration suite." >&2
  exit 1
fi

if command -v cygpath >/dev/null 2>&1; then
  REPO_ROOT_MOUNT="$(cygpath -m "$REPO_ROOT")"
else
  REPO_ROOT_MOUNT="$REPO_ROOT"
fi
echo "Running the CI Semgrep scan..."
MSYS_NO_PATHCONV=1 docker run --rm \
  -v "$REPO_ROOT_MOUNT:/src:ro" \
  -w /src \
  semgrep/semgrep:1.185.0 \
  semgrep scan --error \
    --exclude='**/.next/**' --exclude='**/dist/**' \
    --exclude='**/node_modules/**' --exclude='**/coverage/**' \
    --config p/owasp-top-ten --config p/typescript apps

echo "Verifying full-SHA pins for all GitHub Actions..."
node scripts/check-pinned-actions.mjs

echo "Reviewing installed dependency licenses..."
node --test scripts/check-license-inventory.test.mjs
NODE_NO_WARNINGS=1 run_pnpm licenses list --json > "$LICENSE_RESULTS"
node scripts/check-license-inventory.mjs "$LICENSE_RESULTS"

POSTGRES_DB="uneventful_ci"
POSTGRES_USER="uneventful_ci_bootstrap"
BOOTSTRAP_PASSWORD="$("$NODE_BIN" -p "require('node:crypto').randomBytes(24).toString('base64url')")"
MIGRATOR_PASSWORD="$("$NODE_BIN" -p "require('node:crypto').randomBytes(24).toString('base64url')")"
APP_PASSWORD="$("$NODE_BIN" -p "require('node:crypto').randomBytes(24).toString('base64url')")"
REDIS_PASSWORD="$("$NODE_BIN" -p "require('node:crypto').randomBytes(24).toString('base64url')")"
PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64="$("$NODE_BIN" -p "require('node:crypto').randomBytes(32).toString('base64')")"
OBJECT_STORAGE_ACCESS_KEY="e2e$("$NODE_BIN" -p "require('node:crypto').randomBytes(12).toString('hex')")"
OBJECT_STORAGE_SECRET_KEY="$("$NODE_BIN" -p "require('node:crypto').randomBytes(32).toString('hex')")"

POSTGRES_IMAGE="uneventful-postgres:local"
REDIS_IMAGE="uneventful-redis:local"
OBJECT_STORAGE_IMAGE="ghcr.io/versity/versitygw@sha256:dd880fd85c3faba0411da8798d3f6f0827a779d962f257f3624b1fef76d56b7b"

echo "Building patched PostgreSQL and Redis images from pinned base digests..."
docker build --pull --file infra/images/postgres/Dockerfile --tag "$POSTGRES_IMAGE" .
docker build --pull --file infra/images/redis/Dockerfile --tag "$REDIS_IMAGE" .

echo "Starting the disposable PostgreSQL 17 container..."
docker run --detach --rm \
  --name "$POSTGRES_CONTAINER" \
  --publish 127.0.0.1::5432 \
  --env POSTGRES_DB="$POSTGRES_DB" \
  --env POSTGRES_USER="$POSTGRES_USER" \
  --env POSTGRES_PASSWORD="$BOOTSTRAP_PASSWORD" \
  --health-cmd "pg_isready -U $POSTGRES_USER -d $POSTGRES_DB" \
  --health-interval 5s \
  --health-timeout 5s \
  --health-retries 20 \
  "$POSTGRES_IMAGE" >/dev/null

echo "Starting the disposable Redis 7 container..."
docker run --detach --rm \
  --name "$REDIS_CONTAINER" \
  --publish 127.0.0.1::6379 \
  --health-cmd "redis-cli --no-auth-warning -a $REDIS_PASSWORD ping" \
  --health-interval 5s \
  --health-timeout 5s \
  --health-retries 20 \
  "$REDIS_IMAGE" \
  redis-server --requirepass "$REDIS_PASSWORD" >/dev/null

echo "Starting the disposable S3-compatible object-storage container..."
MSYS_NO_PATHCONV=1 docker run --detach \
  --name "$OBJECT_STORAGE_CONTAINER" \
  --publish 127.0.0.1::7070 \
  --env ROOT_ACCESS_KEY="$OBJECT_STORAGE_ACCESS_KEY" \
  --env ROOT_SECRET_KEY="$OBJECT_STORAGE_SECRET_KEY" \
  "$OBJECT_STORAGE_IMAGE" \
  --port :7070 --health /health --quiet posix /tmp >/dev/null
OBJECT_STORAGE_RUNNING="$(
  docker inspect --format='{{.State.Running}}' "$OBJECT_STORAGE_CONTAINER" 2>/dev/null || true
)"
if [ "$OBJECT_STORAGE_RUNNING" != "true" ]; then
  docker logs "$OBJECT_STORAGE_CONTAINER" >&2 || true
  echo "The object-storage container exited during startup." >&2
  exit 1
fi

wait_for_healthy() {
  local container="$1"
  local description="$2"
  local attempt=0
  local health

  while [ "$attempt" -lt 60 ]; do
    health="$(docker inspect --format='{{.State.Health.Status}}' "$container" 2>/dev/null || true)"
    if [ "$health" = "healthy" ]; then
      return
    fi
    if [ "$health" = "unhealthy" ]; then
      echo "$description container failed its health check." >&2
      return 1
    fi
    attempt=$((attempt + 1))
    sleep 1
  done

  echo "Timed out waiting for the $description container to become healthy." >&2
  return 1
}

wait_for_healthy "$POSTGRES_CONTAINER" "PostgreSQL"
wait_for_healthy "$REDIS_CONTAINER" "Redis"

POSTGRES_PORT="$(docker port "$POSTGRES_CONTAINER" 5432/tcp | awk -F: 'END { print $NF }')"
REDIS_PORT="$(docker port "$REDIS_CONTAINER" 6379/tcp | awk -F: 'END { print $NF }')"
OBJECT_STORAGE_PORT="$(docker port "$OBJECT_STORAGE_CONTAINER" 7070/tcp | awk -F: 'END { print $NF }')"

if [ -z "$POSTGRES_PORT" ] || [ -z "$REDIS_PORT" ] || [ -z "$OBJECT_STORAGE_PORT" ]; then
  echo "Could not determine the temporary integration-service host ports." >&2
  exit 1
fi

DATABASE_URL="postgresql://uneventful_app:$APP_PASSWORD@127.0.0.1:$POSTGRES_PORT/$POSTGRES_DB?schema=public"
MIGRATION_DATABASE_URL="postgresql://uneventful_migrator:$MIGRATOR_PASSWORD@127.0.0.1:$POSTGRES_PORT/$POSTGRES_DB?schema=public"
SHADOW_DATABASE_URL="postgresql://uneventful_migrator:$MIGRATOR_PASSWORD@127.0.0.1:$POSTGRES_PORT/${POSTGRES_DB}_shadow?schema=public"
TEST_DATABASE_URL="$DATABASE_URL"
TEST_MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL"
TEST_REDIS_URL="redis://:$REDIS_PASSWORD@127.0.0.1:$REDIS_PORT"
REDIS_URL="$TEST_REDIS_URL"
OBJECT_STORAGE_ENDPOINT="http://127.0.0.1:$OBJECT_STORAGE_PORT"
AWS_ACCESS_KEY_ID="$OBJECT_STORAGE_ACCESS_KEY"
AWS_SECRET_ACCESS_KEY="$OBJECT_STORAGE_SECRET_KEY"

validate_local_url DATABASE_URL "$DATABASE_URL"
validate_local_url MIGRATION_DATABASE_URL "$MIGRATION_DATABASE_URL"
validate_local_url SHADOW_DATABASE_URL "$SHADOW_DATABASE_URL"
validate_local_url TEST_DATABASE_URL "$TEST_DATABASE_URL"
validate_local_url TEST_MIGRATION_DATABASE_URL "$TEST_MIGRATION_DATABASE_URL"
validate_local_url TEST_REDIS_URL "$TEST_REDIS_URL"
validate_local_url OBJECT_STORAGE_ENDPOINT "$OBJECT_STORAGE_ENDPOINT"

echo "Waiting for the S3-compatible object-storage endpoint..."
storage_ready=0
for ((attempt = 0; attempt < 60; attempt++)); do
  if "$NODE_BIN" - "$OBJECT_STORAGE_ENDPOINT/health" <<'NODE'
const [url] = process.argv.slice(2);
fetch(url).then((response) => process.exit(response.ok ? 0 : 1), () => process.exit(1));
NODE
  then
    storage_ready=1
    break
  fi
  sleep 1
done
if [ "$storage_ready" != "1" ]; then
  echo "The object-storage endpoint did not become ready." >&2
  exit 1
fi

export DATABASE_URL MIGRATION_DATABASE_URL SHADOW_DATABASE_URL TEST_DATABASE_URL
export TEST_MIGRATION_DATABASE_URL TEST_REDIS_URL REDIS_URL
export OBJECT_STORAGE_ENDPOINT AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
export PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64
export NODE_ENV=test
export DATABASE_POOL_MAX="${DATABASE_POOL_MAX:-10}"
export DATABASE_POOL_IDLE_TIMEOUT_MS="${DATABASE_POOL_IDLE_TIMEOUT_MS:-10000}"
export DATABASE_POOL_CONNECTION_TIMEOUT_MS="${DATABASE_POOL_CONNECTION_TIMEOUT_MS:-15000}"
export REDIS_MAX_CLIENTS="${REDIS_MAX_CLIENTS:-256}"
export REDIS_CONNECT_TIMEOUT_MS="${REDIS_CONNECT_TIMEOUT_MS:-5000}"
export REDIS_MAX_RETRIES_PER_REQUEST="${REDIS_MAX_RETRIES_PER_REQUEST:-1}"
export UNEVENTFUL_MIGRATOR_DB_PASSWORD="$MIGRATOR_PASSWORD"
export UNEVENTFUL_APP_DB_PASSWORD="$APP_PASSWORD"

docker exec -i \
  --env "UNEVENTFUL_MIGRATOR_DB_PASSWORD=$MIGRATOR_PASSWORD" \
  --env "UNEVENTFUL_APP_DB_PASSWORD=$APP_PASSWORD" \
  "$POSTGRES_CONTAINER" \
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  < "$REPO_ROOT/apps/api/prisma/provision-roles.sql"

echo "Applying all migrations to the disposable PostgreSQL database..."
run_pnpm --filter @uneventful/api db:deploy
echo "Dry-running legacy push-subscription encryption..."
run_pnpm --filter @uneventful/api privacy:encrypt-push-subscriptions --dry-run
echo "Encrypting any legacy push-subscription data..."
run_pnpm --filter @uneventful/api privacy:encrypt-push-subscriptions

echo "Verifying Prisma migrations match the schema..."
run_pnpm --filter @uneventful/api exec prisma migrate diff \
  --from-migrations prisma/migrations \
  --to-schema prisma/schema.prisma \
  --exit-code

echo "Seeding the disposable database to match CI..."
run_ci_seed

echo "Verifying database constraints and application-role privileges..."
MIGRATION_DATABASE_URL="$DATABASE_URL" \
  run_pnpm --filter @uneventful/api exec prisma db execute --file prisma/verify-constraints.sql

echo "Verifying audit-log triggers as the migration owner..."
run_pnpm --filter @uneventful/api exec prisma db execute --file prisma/verify-audit-immutability.sql

echo "Verifying the seed command refuses production..."
if seed_output="$(
  NODE_ENV=production \
    DATABASE_URL=postgresql://invalid:invalid@localhost/invalid \
    run_pnpm --filter @uneventful/api exec tsx prisma/seed.ts 2>&1
)"; then
  echo "Seed unexpectedly succeeded with NODE_ENV=production." >&2
  exit 1
fi
if ! grep -Fq "Database seeding is disabled in production." <<<"$seed_output"; then
  echo "Seed failed for a reason other than the production guard." >&2
  printf '%s\n' "$seed_output" >&2
  exit 1
fi
echo "Seed refused production as expected."

if [ "${RUN_E2E:-0}" = "1" ]; then
  echo "Verifying the Playwright test-count minimum..."
  run_pnpm --filter @uneventful/web exec playwright test --list --reporter=json \
    > "$PLAYWRIGHT_RESULTS"
  node - "$PLAYWRIGHT_RESULTS" <<'NODE'
const fs = require('node:fs');
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const count = (suites) => suites.reduce(
  (total, suite) => total + (suite.specs?.length ?? 0) + count(suite.suites ?? []),
  0
);
const testCount = count(report.suites);
const minimum = 38;
console.log(`Playwright test count: ${testCount}`);
if (testCount < minimum) {
  console.error(`The Playwright suite contains ${testCount} tests; minimum is ${minimum}.`);
  process.exit(1);
}
NODE
  echo "Running the full Playwright suite against the disposable API, PostgreSQL, and Redis..."
run_pnpm --filter @uneventful/web test:e2e "${PLAYWRIGHT_ARGS[@]}"

  echo "Running the pinned k6 security load scenarios..."
  bash scripts/run-security-load-tests.sh

run_local_zap_scans
fi

echo "Running API PostgreSQL and Redis integration tests..."
run_pnpm --filter @uneventful/api test:integration \
--reporter=default \
--reporter=json \
"--outputFile.json=$INTEGRATION_RESULTS"
node - "$INTEGRATION_RESULTS" <<'NODE'
const fs = require('node:fs');
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const count = report.numTotalTests;
const minimum = 143;
console.log(`API integration test count: ${count}`);
if (!Number.isSafeInteger(count) || count < minimum) {
console.error(`The API integration suite ran ${count} tests; minimum is ${minimum}.`);
process.exit(1);
}
NODE

echo "Integration tests passed; disposable containers will now be removed."

if [ "${RUN_E2E:-0}" = "1" ]; then
  echo "Building the full workspace before checking for generated untracked files..."
  untracked_before_build="$(git ls-files --others --exclude-standard | LC_ALL=C sort)"
  NEXT_PUBLIC_WEB_ORIGIN=http://localhost:3000 \
    NEXT_PUBLIC_API_BASE_URL=http://localhost:3001/api/v1 \
    run_pnpm build

  untracked_after_build="$(git ls-files --others --exclude-standard | LC_ALL=C sort)"
  new_untracked="$(comm -13 \
    <(printf '%s\n' "$untracked_before_build") \
    <(printf '%s\n' "$untracked_after_build") | sed '/^$/d')"
  if [ -n "$new_untracked" ]; then
    echo "Build created new untracked files:" >&2
    printf '%s\n' "$new_untracked" >&2
    exit 1
  fi
  echo "Build created no new untracked files."
fi
