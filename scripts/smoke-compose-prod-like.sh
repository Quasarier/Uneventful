#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Docker Engine and Docker Compose are required." >&2
  exit 1
fi

node_bin="$(command -v node || command -v node.exe || true)"
if [ -z "$node_bin" ]; then
  echo "Node.js is required to generate throwaway smoke-test credentials." >&2
  exit 1
fi

run_id="$(date +%s)-$$"
project_name="uneventful-prodlike-${run_id}"
temporary_root="$("$node_bin" -e '
const path = require("node:path");
const root = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "Temp")
  : require("node:os").tmpdir();
const match = root.match(/^([A-Za-z]):\\(.*)$/);
const mount = process.platform === "linux" ? `/mnt/${match?.[1].toLowerCase()}` : `/${match?.[1].toLowerCase()}`;
console.log(match ? `${mount}/${match[2].replaceAll("\\", "/")}` : root);
')"
if [ -d /mnt/c ] && [[ "$temporary_root" =~ ^/([A-Za-z])/(.*)$ ]]; then
  drive="$(printf '%s' "${BASH_REMATCH[1]}" | tr '[:upper:]' '[:lower:]')"
  temporary_root="/mnt/$drive/${BASH_REMATCH[2]}"
fi
temporary_dir="$(mktemp -d "$temporary_root/uneventful-prodlike.XXXXXX")"
environment_file="$temporary_dir/prod-like.env"
compose_environment_file="$environment_file"
if command -v cygpath >/dev/null 2>&1; then
  compose_environment_file="$(cygpath -m "$environment_file")"
else
  compose_environment_file="$("$node_bin" -e '
const value = process.argv[1];
const match = value.match(/^\/(?:mnt\/)?([A-Za-z])\/(.*)$/);
console.log(match ? `${match[1].toUpperCase()}:/${match[2]}` : value);
' "$environment_file")"
fi
compose_repo_root="$("$node_bin" -e '
const value = process.argv[1];
const match = value.match(/^\/(?:mnt\/)?([A-Za-z])\/(.*)$/);
console.log(match ? `${match[1].toUpperCase()}:/${match[2]}` : value);
' "$repo_root")"
compose=(
  docker compose
  --project-name "$project_name"
  --env-file "$compose_environment_file"
  --file "$compose_repo_root/compose.prod-like.yml"
)

cleanup() {
  status=$?
  trap - EXIT INT TERM
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$temporary_dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

(
  cd "$repo_root/apps/api"
  "$node_bin" <<'NODE'
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const net = require('node:net');
const webPush = require('web-push');
const jwt = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ticket = generateKeyPairSync('ed25519');
const vapid = webPush.generateVAPIDKeys();
const password = () => randomBytes(32).toString('hex');
const encoded = (value) => Buffer.from(value).toString('base64');
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) =>
    server.listen(0, '127.0.0.1', resolve).on('error', reject)
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a port.');
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  return address.port;
}
async function main() {
const appPassword = password();
const migratorPassword = password();
const redisPassword = password();
const dbName = 'uneventful_prodlike';
const values = {
  POSTGRES_DB: dbName,
  POSTGRES_USER: 'uneventful_bootstrap',
  POSTGRES_PASSWORD: password(),
  UNEVENTFUL_APP_DB_PASSWORD: appPassword,
  UNEVENTFUL_MIGRATOR_DB_PASSWORD: migratorPassword,
  DATABASE_URL: `postgresql://uneventful_app:${appPassword}@postgres:5432/${dbName}?schema=public`,
  MIGRATION_DATABASE_URL: `postgresql://uneventful_migrator:${migratorPassword}@postgres:5432/${dbName}?schema=public`,
  SHADOW_DATABASE_URL: `postgresql://uneventful_migrator:${migratorPassword}@postgres:5432/${dbName}_shadow?schema=public`,
  REDIS_PASSWORD: redisPassword,
  REDIS_URL: `redis://:${redisPassword}@redis:6379`,
  REDIS_MAX_CLIENTS: '256',
  DATABASE_POOL_MAX: '10',
  DATABASE_POOL_IDLE_TIMEOUT_MS: '10000',
  DATABASE_POOL_CONNECTION_TIMEOUT_MS: '5000',
  REDIS_CONNECT_TIMEOUT_MS: '5000',
  REDIS_MAX_RETRIES_PER_REQUEST: '1',
  OBJECT_STORAGE_BUCKET: 'uneventful-prodlike-assets',
  OBJECT_STORAGE_REGION: 'us-east-1',
  GOOGLE_CLIENT_ID: `smoke-${randomBytes(20).toString('hex')}`,
  GOOGLE_CLIENT_SECRET: randomBytes(32).toString('base64url'),
  GOOGLE_CALLBACK_URL: 'https://api.example.edu/api/v1/auth/google/callback',
  UNIVERSITY_EMAIL_DOMAIN: 'example.edu',
  CAMPUS_TIME_ZONE: 'America/New_York',
  WEB_ORIGIN: 'https://campus.example.edu',
  TRUST_PROXY_HOPS: '0',
  METRICS_BEARER_TOKEN: randomBytes(32).toString('base64url'),
  SESSION_SECRET: randomBytes(32).toString('base64url'),
  JWT_PRIVATE_KEY_B64: encoded(jwt.privateKey.export({ type: 'pkcs8', format: 'pem' })),
  JWT_PUBLIC_KEY_B64: encoded(jwt.publicKey.export({ type: 'spki', format: 'pem' })),
  JWT_KEY_ID: 'prodlike-current',
  TICKET_SIGNING_PRIVATE_KEY_B64: encoded(ticket.privateKey.export({ type: 'pkcs8', format: 'der' })),
  TICKET_SIGNING_PUBLIC_KEY_B64: encoded(ticket.publicKey.export({ type: 'spki', format: 'der' })),
  TICKET_SIGNING_KEY_ID: 'prodlike-ticket-current',
  JWT_ISSUER: 'https://api.example.edu',
  JWT_AUDIENCE: 'uneventful-api',
  REFRESH_TOKEN_TTL_DAYS: '30',
  NOTIFICATION_EMAIL_PROVIDER: 'resend',
  NOTIFICATION_EMAIL_API_KEY: randomBytes(32).toString('base64url'),
  NOTIFICATION_EMAIL_FROM_ADDRESS: 'notifications@example.edu',
  NOTIFICATION_UNSUBSCRIBE_SECRET: randomBytes(32).toString('base64url'),
  WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey,
  WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey,
  WEB_PUSH_VAPID_SUBJECT: 'mailto:security@example.edu',
  PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64: randomBytes(32).toString('base64'),
  API_PORT: String(await freePort()),
  WEB_PORT: String(await freePort()),
  NEXT_PUBLIC_WEB_ORIGIN: 'https://campus.example.edu',
  NEXT_PUBLIC_API_BASE_URL: 'https://api.example.edu/api/v1',
  API_IMAGE: 'uneventful-api:local',
  MIGRATOR_IMAGE: 'uneventful-api-migrate:local',
  WEB_IMAGE: 'uneventful-web:local',
  BACKUP_ENCRYPTION_KEY_B64: randomBytes(32).toString('base64'),
};
for (const [key, value] of Object.entries(values)) {
  if (!value) throw new Error(`Missing generated smoke value: ${key}`);
  process.stdout.write(`${key}=${value}\n`);
}
}
main().catch(() => {
  process.stderr.write('Could not generate production-like smoke configuration.\n');
  process.exitCode = 1;
});
NODE
) >"$environment_file"
chmod 600 "$environment_file"

set -a
source "$environment_file"
set +a

echo "Validating the production-like Compose configuration..."
"${compose[@]}" config --quiet
"${compose[@]}" config --format json | "$node_bin" -e '
let configuration = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { configuration += chunk; });
process.stdin.on("end", () => {
  const api = JSON.parse(configuration).services.api.environment;
  for (const name of [
    "PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64",
    "JWT_PREVIOUS_KEY_ID",
    "JWT_PREVIOUS_PUBLIC_KEY_B64",
    "TICKET_SIGNING_PREVIOUS_KEY_ID",
    "TICKET_SIGNING_PREVIOUS_PUBLIC_KEY_B64",
  ]) {
    const value = api[name];
    const state = value ? "configured" : value === "" ? "empty" : "missing";
    if (name === "PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64" && value) {
      const valid = /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, "base64").length === 32;
      console.log(`API ${name}: ${valid ? "valid 32-byte key" : "invalid key format"}`);
    } else {
      console.log(`API ${name}: ${state}`);
    }
  }
});
'
echo "Building patched database, Redis, API, migration, seed, and web images without cached build layers..."
"${compose[@]}" build --pull --no-cache postgres redis api migrate seed web

echo "Starting PostgreSQL and Redis and waiting for health checks..."
if ! "${compose[@]}" up --detach --wait postgres redis; then
  echo "Production-like services failed to start; recent service logs follow:" >&2
  "${compose[@]}" logs --no-color --tail=100 postgres redis >&2 || true
  exit 1
fi

echo "Provisioning separate database roles without a host bind mount..."
"${compose[@]}" exec -T postgres psql \
  -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  < "$repo_root/apps/api/prisma/provision-roles.sql"

echo "Starting the API and web stack and waiting for health checks..."
if ! "${compose[@]}" up --detach --wait api web; then
  echo "Production-like services failed to start; recent service logs follow:" >&2
  "${compose[@]}" logs --no-color --tail=100 migrate api web >&2 || true
  exit 1
fi

for service in postgres redis api web migrate; do
  container_id="$("${compose[@]}" ps --all --quiet "$service")"
  if [ -z "$container_id" ]; then
    echo "Compose did not create the $service container." >&2
    exit 1
  fi
  readonly_root="$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$container_id")"
  if [ "$readonly_root" != true ]; then
    echo "The $service container does not have a read-only root filesystem." >&2
    exit 1
  fi
  if [ "$service" = migrate ]; then
    configured_user="$(docker inspect --format '{{.Config.User}}' "$container_id")"
    if [ -z "$configured_user" ] || [ "$configured_user" = 0 ] || [ "$configured_user" = root ]; then
      echo "The migration container is not configured to run as a non-root user." >&2
      exit 1
    fi
  else
    container_uid="$("${compose[@]}" exec -T "$service" id -u | tr -d '\r\n')"
    if [ "$container_uid" = 0 ] || [ -z "$container_uid" ]; then
      echo "The $service container is running as root." >&2
      exit 1
    fi
  fi
done

for service_port in 'postgres 5432' 'redis 6379'; do
  read -r service port <<<"$service_port"
  container_id="$("${compose[@]}" ps --all --quiet "$service")"
  published_ports="$(docker inspect --format '{{json .NetworkSettings.Ports}}' "$container_id")"
  if ! "$node_bin" -e '
    const ports = JSON.parse(process.argv[1] || "{}");
    const published = Object.values(ports ?? {}).some(
      (bindings) => Array.isArray(bindings) && bindings.some((binding) => Boolean(binding.HostPort)),
    );
    process.exit(published ? 1 : 0);
  ' "$published_ports"; then
    echo "Compose unexpectedly maps $service port $port to the host." >&2
    exit 1
  fi
done

echo "Checking API readiness..."
curl --fail --silent --show-error "http://127.0.0.1:$API_PORT/api/v1/health/ready"
printf '\n'

role_check="$("${compose[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \
  "SELECT has_table_privilege('uneventful_migrator', 'public._prisma_migrations', 'SELECT') AND NOT has_table_privilege('uneventful_app', 'public._prisma_migrations', 'SELECT') AND NOT has_schema_privilege('uneventful_app', 'public', 'CREATE') AND (SELECT count(*) > 0 FROM public._prisma_migrations)")"
if [ "$role_check" != t ]; then
  echo "Migration-role separation or applied migration verification failed." >&2
  exit 1
fi

echo "Seeding production-like test data, then validating encrypted backup and restore..."
"${compose[@]}" run --rm --no-deps seed
bash "$repo_root/scripts/test-postgres-backup-restore.sh" "$environment_file" "${POSTGRES_DB}_restore" "$project_name"

echo "Compose smoke checks passed: non-root users, read-only roots, private DB/Redis ports, readiness, migration-role separation, and encrypted restore."
