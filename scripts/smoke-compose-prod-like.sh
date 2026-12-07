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
tls_directory="$temporary_dir/tls"
tls_ca_directory="$tls_directory/public"
tls_private_directory="$tls_directory/private"
mkdir -p "$tls_ca_directory" "$tls_private_directory"
chmod 700 "$tls_directory" "$tls_private_directory"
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
compose_tls_directory="$("$node_bin" -e '
const value = process.argv[1];
const match = value.match(/^\/(?:mnt\/)?([A-Za-z])\/(.*)$/);
console.log(match ? `${match[1].toUpperCase()}:/${match[2]}` : value);
' "$tls_directory")"
compose_tls_ca_directory="$("$node_bin" -e '
const value = process.argv[1];
const match = value.match(/^\/(?:mnt\/)?([A-Za-z])\/(.*)$/);
console.log(match ? `${match[1].toUpperCase()}:/${match[2]}` : value);
' "$tls_ca_directory")"
postgres_tls_volume="${project_name}-postgres-tls"
redis_tls_volume="${project_name}-redis-tls"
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
  TLS_CA_DIR="$compose_tls_ca_directory" \
    POSTGRES_TLS_VOLUME_NAME="$postgres_tls_volume" \
    REDIS_TLS_VOLUME_NAME="$redis_tls_volume" \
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
  DATABASE_URL: databaseUrl('uneventful_app', appPassword, dbName),
  MIGRATION_DATABASE_URL: databaseUrl('uneventful_migrator', migratorPassword, dbName),
  SHADOW_DATABASE_URL: databaseUrl('uneventful_migrator', migratorPassword, `${dbName}_shadow`),
  DATABASE_TLS_CA_CERT_PATH: '/run/uneventful-tls/postgres-ca.pem',
  REDIS_TLS_CA_CERT_PATH: '/run/uneventful-tls/redis-ca.pem',
  REDIS_PASSWORD: redisPassword,
  REDIS_URL: `rediss://:${redisPassword}@redis:6379`,
  REDIS_MAX_CLIENTS: '256',
  DATABASE_POOL_MAX: '10',
  DATABASE_POOL_IDLE_TIMEOUT_MS: '10000',
  DATABASE_POOL_CONNECTION_TIMEOUT_MS: '15000',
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
  TLS_CA_DIR: process.env.TLS_CA_DIR,
  POSTGRES_TLS_VOLUME_NAME: process.env.POSTGRES_TLS_VOLUME_NAME,
  REDIS_TLS_VOLUME_NAME: process.env.REDIS_TLS_VOLUME_NAME,
};
function databaseUrl(username, password, database) {
  const url = new URL(`postgresql://postgres:5432/${database}`);
  url.username = username;
  url.password = password;
  url.searchParams.set('schema', 'public');
  url.searchParams.set('sslmode', 'verify-full');
  url.searchParams.set('sslrootcert', '/run/uneventful-tls/postgres-ca.pem');
  return url.toString();
}
function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}
for (const [key, value] of Object.entries(values)) {
  if (!value) throw new Error(`Missing generated smoke value: ${key}`);
  process.stdout.write(`${key}=${shellQuote(value)}\n`);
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
bootstrap_database_url="$(DATABASE_URL="$DATABASE_URL" POSTGRES_USER="$POSTGRES_USER" POSTGRES_PASSWORD="$POSTGRES_PASSWORD" "$node_bin" -e '
const url = new URL(process.env.DATABASE_URL);
url.username = process.env.POSTGRES_USER;
url.password = process.env.POSTGRES_PASSWORD;
url.searchParams.delete("schema");
process.stdout.write(url.toString());
')"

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

echo "Generating ephemeral PostgreSQL and Redis TLS certificates from a throwaway CA..."
MSYS_NO_PATHCONV=1 docker run --rm --user 0:0 \
  --entrypoint /bin/sh \
  --mount "type=bind,source=$compose_tls_directory,target=/out" \
  uneventful-postgres:local \
  -euc '
    mkdir -p /out/public /out/private
    umask 077
    openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 2 \
      -subj "/CN=Uneventful production-like smoke CA" \
      -addext "basicConstraints=critical,CA:TRUE" \
      -addext "keyUsage=critical,keyCertSign,cRLSign" \
      -keyout /out/private/ca.key \
      -out /out/public/postgres-ca.pem
    cp /out/public/postgres-ca.pem /out/public/redis-ca.pem
    for service in postgres redis; do
      openssl req -newkey rsa:2048 -sha256 -nodes \
        -subj "/CN=$service" \
        -keyout "/out/private/$service.key" \
        -out "/out/private/$service.csr"
      printf "basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s,IP:127.0.0.1\n" "$service" \
        >"/out/private/$service.ext"
      openssl x509 -req -sha256 -days 2 \
        -in "/out/private/$service.csr" \
        -CA /out/public/postgres-ca.pem \
        -CAkey /out/private/ca.key \
        -CAcreateserial \
        -extfile "/out/private/$service.ext" \
        -out "/out/private/$service.crt"
    done
    chmod 0755 /out/public
    chmod 0644 /out/public/postgres-ca.pem /out/public/redis-ca.pem
    cat > /out/private/pg_hba.conf <<EOF
local all all scram-sha-256
hostnossl all all 0.0.0.0/0 reject
hostnossl all all ::/0 reject
hostssl all all 0.0.0.0/0 scram-sha-256
hostssl all all ::/0 scram-sha-256
EOF
  '

docker volume create \
  --label "com.docker.compose.project=$project_name" \
  --label "com.docker.compose.volume=prodlike_postgres_tls" \
  "$POSTGRES_TLS_VOLUME_NAME" >/dev/null
docker volume create \
  --label "com.docker.compose.project=$project_name" \
  --label "com.docker.compose.volume=prodlike_redis_tls" \
  "$REDIS_TLS_VOLUME_NAME" >/dev/null
MSYS_NO_PATHCONV=1 docker run --rm --user 0:0 \
  --entrypoint /bin/sh \
  --mount "type=volume,source=$POSTGRES_TLS_VOLUME_NAME,target=/run/postgres-tls" \
  --mount "type=bind,source=$compose_tls_directory,target=/input,readonly" \
  uneventful-postgres:local \
  -euc '
    chown postgres:postgres /run/postgres-tls
    install -o postgres -g postgres -m 0644 /input/private/postgres.crt /run/postgres-tls/postgres.crt
    install -o postgres -g postgres -m 0600 /input/private/postgres.key /run/postgres-tls/postgres.key
    install -o postgres -g postgres -m 0644 /input/private/pg_hba.conf /run/postgres-tls/pg_hba.conf
  '
MSYS_NO_PATHCONV=1 docker run --rm --user 0:0 \
  --entrypoint /bin/sh \
  --mount "type=volume,source=$REDIS_TLS_VOLUME_NAME,target=/run/redis-tls" \
  --mount "type=bind,source=$compose_tls_directory,target=/input,readonly" \
  uneventful-redis:local \
  -euc '
    chown redis:redis /run/redis-tls
    install -o redis -g redis -m 0644 /input/private/redis.crt /run/redis-tls/redis.crt
    install -o redis -g redis -m 0600 /input/private/redis.key /run/redis-tls/redis.key
    install -o redis -g redis -m 0644 /input/public/redis-ca.pem /run/redis-tls/redis-ca.pem
  '

echo "Starting PostgreSQL and Redis and waiting for health checks..."
if ! "${compose[@]}" up --detach --wait postgres redis; then
  echo "Production-like services failed to start; recent service logs follow:" >&2
  "${compose[@]}" logs --no-color --tail=100 postgres redis >&2 || true
  exit 1
fi

echo "Provisioning separate database roles without a host bind mount..."
"${compose[@]}" exec -T postgres psql \
  "$bootstrap_database_url" \
  -v ON_ERROR_STOP=1 \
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

database_tls_check="$("${compose[@]}" exec -T postgres psql "$bootstrap_database_url" -Atc \
  "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()")"
if [ "$database_tls_check" != t ]; then
  echo "PostgreSQL connection did not negotiate verified TLS." >&2
  exit 1
fi

redis_tls_check="$("${compose[@]}" exec -T redis sh -ec \
  'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --tls --cacert /run/redis-tls/redis-ca.pem -h 127.0.0.1 -p 6379 PING')"
if [ "$redis_tls_check" != PONG ]; then
  echo "Redis TLS health check failed." >&2
  exit 1
fi

role_check="$("${compose[@]}" exec -T postgres psql "$bootstrap_database_url" -Atc \
  "SELECT has_table_privilege('uneventful_migrator', 'public._prisma_migrations', 'SELECT') AND NOT has_table_privilege('uneventful_app', 'public._prisma_migrations', 'SELECT') AND NOT has_schema_privilege('uneventful_app', 'public', 'CREATE') AND (SELECT count(*) > 0 FROM public._prisma_migrations)")"
if [ "$role_check" != t ]; then
  echo "Migration-role separation or applied migration verification failed." >&2
  exit 1
fi

echo "Seeding production-like test data, then validating encrypted backup and restore..."
"${compose[@]}" run --rm --no-deps seed
bash "$repo_root/scripts/test-postgres-backup-restore.sh" "$environment_file" "${POSTGRES_DB}_restore" "$project_name"

echo "Compose smoke checks passed: non-root users, read-only roots, private DB/Redis ports, readiness, migration-role separation, and encrypted restore."
