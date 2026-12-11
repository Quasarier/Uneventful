#!/usr/bin/env bash
set -Eeuo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if command -v cygpath >/dev/null 2>&1; then
  REPO_ROOT_MOUNT="$(cygpath -m "$REPO_ROOT")"
else
  REPO_ROOT_MOUNT="$REPO_ROOT"
fi

for required in DATABASE_URL REDIS_URL OBJECT_STORAGE_ENDPOINT AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY; do
  if [[ -z "${!required:-}" ]]; then
    echo "$required is required to run the isolated security load tests." >&2
    exit 1
  fi
done

NODE_BIN="$(command -v node || command -v node.exe || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "Node.js is required to generate the test-only auth secret." >&2
  exit 1
fi

API_PORT="${API_PORT:-3101}"
RSVP_BURST_REPEATS="${RSVP_BURST_REPEATS:-1}"
if [[ ! "$RSVP_BURST_REPEATS" =~ ^[1-5]$ ]]; then
  echo "RSVP_BURST_REPEATS must be between 1 and 5." >&2
  exit 1
fi
E2E_TEST_AUTH_BYPASS_SECRET="$("$NODE_BIN" -p "require('node:crypto').randomBytes(32).toString('base64url')")"
API_LOG="$(mktemp)"
API_PID=''

cleanup() {
  status=$?
  trap - EXIT INT TERM
  if [[ -n "$API_PID" ]]; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
  rm -f "$API_LOG"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export E2E_TEST_AUTH_BYPASS=1
export E2E_TEST_AUTH_BYPASS_SECRET
export RSVP_LOAD_TIMING=1
export NODE_ENV=test
export DATABASE_POOL_MAX="${DATABASE_POOL_MAX:-10}"
export DATABASE_POOL_IDLE_TIMEOUT_MS="${DATABASE_POOL_IDLE_TIMEOUT_MS:-10000}"
export DATABASE_POOL_CONNECTION_TIMEOUT_MS="${DATABASE_POOL_CONNECTION_TIMEOUT_MS:-15000}"
export REDIS_MAX_CLIENTS="${REDIS_MAX_CLIENTS:-256}"
export REDIS_CONNECT_TIMEOUT_MS="${REDIS_CONNECT_TIMEOUT_MS:-5000}"
export REDIS_MAX_RETRIES_PER_REQUEST="${REDIS_MAX_RETRIES_PER_REQUEST:-1}"
# The synthetic 200-VU refresh burst shares one source IP; production defaults to 120.
export AUTH_SESSION_RATE_LIMIT_PER_MINUTE="${AUTH_SESSION_RATE_LIMIT_PER_MINUTE:-600}"
export PORT="$API_PORT"
export WEB_ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
export CAMPUS_TIME_ZONE="${CAMPUS_TIME_ZONE:-America/New_York}"

if [[ "$RSVP_BURST_REPEATS" -gt 1 ]]; then
  # Repeated bursts reuse one E2E API process; keep fixture and refresh setup
  # traffic from exhausting the shared anonymous IP limit.
  export ANONYMOUS_RATE_LIMIT_PER_MINUTE=10000
fi

(
  cd "$REPO_ROOT/apps/api"
  exec "$NODE_BIN" --import tsx test/e2e/server.ts
) >"$API_LOG" 2>&1 &
API_PID=$!

API_READY=0
for attempt in {1..60}; do
  if ! kill -0 "$API_PID" 2>/dev/null; then
    break
  fi
  if curl --fail --silent "http://127.0.0.1:$API_PORT/api/v1/health/ready" >/dev/null; then
    API_READY=1
    break
  fi
  sleep 2
done
if [[ "$API_READY" != 1 ]]; then
  echo "The E2E API did not become ready for the load tests." >&2
  exit 1
fi

count_api_5xx_events() {
  node - "$API_LOG" <<'NODE'
const fs = require('node:fs');
const events = fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/).flatMap((line) => {
  try {
    const entry = JSON.parse(line);
    return entry.event === 'e2e_http_5xx' ? [entry] : [];
  } catch {
    return [];
  }
});
console.log(events.length);
NODE
}

report_api_5xx_events() {
  node - "$API_LOG" "$1" <<'NODE'
const fs = require('node:fs');
const offset = Number(process.argv[3]);
const events = fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/).flatMap((line) => {
  try {
    const entry = JSON.parse(line);
    return entry.event === 'e2e_http_5xx' ? [entry] : [];
  } catch {
    return [];
  }
}).slice(offset);
console.error(`RSVP API 5xx diagnostics: ${events.length} event(s).`);
for (const event of events) {
  const safe = {};
  for (const key of ['status', 'errorType', 'errorCode', 'model', 'table', 'column', 'field']) {
    if (typeof event[key] === 'string' || Number.isSafeInteger(event[key])) {
      safe[key] = event[key];
    }
  }
  console.error(`RSVP_API_5XX ${JSON.stringify(safe)}`);
}
NODE
}

IMAGE='grafana/k6:1.5.0@sha256:2072ea9eafa596532d9aee0cc0e0a50cfb0e7fb703981a46179af5f4f22c5ea4'
if [[ "$RSVP_BURST_REPEATS" -gt 1 ]]; then
  echo "RSVP_BURST_REPEATS is set; running only the RSVP scenario for diagnostics."
  test_files=(tests/load/rsvp-burst.js)
else
  test_files=(
    tests/load/rsvp-burst.js
    tests/load/checkin-burst.js
    tests/load/login-refresh-burst.js
    tests/load/dashboard-sockets.js
  )
fi

load_test_failures=0
for test_file in "${test_files[@]}"; do
  repeat_count=1
  if [[ "$test_file" == tests/load/rsvp-burst.js ]]; then
    repeat_count="$RSVP_BURST_REPEATS"
  fi
  for ((run_number = 1; run_number <= repeat_count; run_number++)); do
    echo "Running k6 load scenario: $test_file (run $run_number/$repeat_count)"
    sample_offset=0
    api_error_offset=0
    if [[ "$test_file" == tests/load/rsvp-burst.js ]]; then
      sample_offset="$(node - "$API_LOG" <<'NODE'
const fs = require('node:fs');
const lines = fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/);
const samples = lines.flatMap((line) => {
  const marker = 'RSVP_LOAD_TIMING ';
  const offset = line.indexOf(marker);
  if (offset < 0) return [];
  try {
    return [JSON.parse(line.slice(offset + marker.length))];
  } catch {
    throw new Error('The API emitted a malformed RSVP timing sample.');
  }
});
console.log(samples.length);
NODE
)"
      api_error_offset="$(count_api_5xx_events)"
    fi

    set +e
    MSYS_NO_PATHCONV=1 docker run --rm \
      --add-host host.docker.internal:host-gateway \
      -v "$REPO_ROOT_MOUNT:/src:ro" \
      -w /src \
      "$IMAGE" run \
        --env "API_BASE_URL=http://host.docker.internal:$API_PORT/api/v1" \
        --env "WEB_ORIGIN=$WEB_ORIGIN" \
        --env "E2E_TEST_AUTH_BYPASS_SECRET=$E2E_TEST_AUTH_BYPASS_SECRET" \
        "$test_file"
    run_status=$?
    set -e
    timing_status=0
    if [[ "$test_file" == tests/load/rsvp-burst.js ]]; then
      set +e
      node - "$API_LOG" "$sample_offset" <<'NODE'
const fs = require('node:fs');
const lines = fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/);
const offset = Number(process.argv[3]);
const allSamples = lines.flatMap((line) => {
  const marker = 'RSVP_LOAD_TIMING ';
  const markerOffset = line.indexOf(marker);
  if (markerOffset < 0) return [];
  try {
    return [JSON.parse(line.slice(markerOffset + marker.length))];
  } catch {
    throw new Error('The API emitted a malformed RSVP timing sample.');
  }
});
const samples = allSamples.slice(offset);
if (samples.length !== 200) {
  throw new Error(`Expected 200 RSVP timing samples; found ${samples.length}.`);
}
console.log(`RSVP transaction timing samples: ${samples.length}/200.`);
const metrics = [
  ['transaction acquire', 'transaction_acquire_ms'],
  ['user row lock query', 'user_lock_query_ms'],
  ['event row lock query (wait + SQL)', 'event_lock_query_ms'],
  ['remaining transaction work + commit', 'post_event_lock_ms'],
  ['total transaction', 'total_transaction_ms'],
];
const percentile = (values, fraction) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
};
console.log('RSVP transaction phase durations (ms; p50 / p95 / max):');
for (const [label, key] of metrics) {
  const values = samples.map((sample) => sample[key]);
  if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
    throw new Error(`Invalid RSVP timing values for ${label}.`);
  }
  console.log(
    ` - ${label}: ${percentile(values, 0.5).toFixed(1)} / ` +
    `${percentile(values, 0.95).toFixed(1)} / ${Math.max(...values).toFixed(1)}`,
  );
}
NODE
      timing_status=$?
      set -e
    fi
    if [[ "$run_status" -ne 0 || "$timing_status" -ne 0 ]]; then
      if [[ "$test_file" == tests/load/rsvp-burst.js ]]; then
        report_api_5xx_events "$api_error_offset"
      fi
      if [[ "$test_file" == tests/load/rsvp-burst.js && "$RSVP_BURST_REPEATS" -gt 1 ]]; then
        load_test_failures=1
        echo "RSVP load run $run_number/$repeat_count failed (k6=$run_status, timing=$timing_status); continuing diagnostics." >&2
      elif [[ "$run_status" -ne 0 ]]; then
        exit "$run_status"
      else
        exit "$timing_status"
      fi
    fi
  done
done

if [[ "$load_test_failures" -ne 0 ]]; then
  exit 1
fi
