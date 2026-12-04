#!/usr/bin/env bash
set -Eeuo pipefail

if [ "$#" -ne 3 ]; then
  echo "Usage: $0 COMPOSE_ENV_FILE RESTORE_DATABASE_NAME COMPOSE_PROJECT_NAME" >&2
  exit 2
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/.." && pwd)"
env_file="$1"
restore_database="$2"
project_name="$3"
node_bin="$(command -v node || command -v node.exe || true)"
if [ -z "$node_bin" ]; then
  echo "Node.js is required for the TLS backup/restore test." >&2
  exit 1
fi
if [[ ! "$restore_database" =~ ^[A-Za-z0-9_]+$ ]]; then
  echo "Restore database name must contain only letters, digits, and underscores." >&2
  exit 2
fi
compose=(docker compose --project-name "$project_name" --env-file "$env_file" --file "$repo_root/compose.prod-like.yml")

set -a
source "$env_file"
set +a

source_app_url="$("$node_bin" - "$DATABASE_URL" <<'NODE'
const url = new URL(process.argv[2]);
url.searchParams.delete('schema');
process.stdout.write(url.toString());
NODE
)"
source_migration_url="$("$node_bin" - "$MIGRATION_DATABASE_URL" <<'NODE'
const url = new URL(process.argv[2]);
url.searchParams.delete('schema');
process.stdout.write(url.toString());
NODE
)"
restore_app_url="$("$node_bin" - "$DATABASE_URL" "$restore_database" <<'NODE'
const url = new URL(process.argv[2]);
url.pathname = `/${process.argv[3]}`;
url.searchParams.delete('schema');
process.stdout.write(url.toString());
NODE
)"
restore_migration_url="$("$node_bin" - "$MIGRATION_DATABASE_URL" "$restore_database" <<'NODE'
const url = new URL(process.argv[2]);
url.pathname = `/${process.argv[3]}`;
url.searchParams.delete('schema');
process.stdout.write(url.toString());
NODE
)"
postgres_admin_url="$("$node_bin" - "$MIGRATION_DATABASE_URL" "$POSTGRES_USER" "$POSTGRES_PASSWORD" "$POSTGRES_DB" <<'NODE'
const url = new URL(process.argv[2]);
url.username = process.argv[3];
url.password = process.argv[4];
url.pathname = `/${process.argv[5]}`;
url.searchParams.delete('schema');
url.searchParams.set('sslmode', 'verify-full');
url.searchParams.set('sslrootcert', '/run/uneventful-tls/postgres-ca.pem');
process.stdout.write(url.toString());
NODE
)"
backup_file="$(mktemp)"
cleanup() {
  status=$?
  trap - EXIT INT TERM
  rm -f "$backup_file"
  "${compose[@]}" exec -T postgres psql "$postgres_admin_url" \
    -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$restore_database\"" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

before_counts="$("${compose[@]}" exec -T postgres psql "$source_app_url" -Atc \
  "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM events), (SELECT count(*) FROM rsvps)")"

"${compose[@]}" exec -T -e "BACKUP_DATABASE_URL=$source_migration_url" postgres sh -ec \
  'pg_dump --no-owner --no-acl --format=plain "$BACKUP_DATABASE_URL"' |
  BACKUP_ENCRYPTION_KEY_B64="$BACKUP_ENCRYPTION_KEY_B64" node "$script_dir/backup-crypto.mjs" encrypt >"$backup_file"
chmod 600 "$backup_file"

"${compose[@]}" exec -T postgres psql "$postgres_admin_url" -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$restore_database\" OWNER uneventful_migrator" >/dev/null
BACKUP_ENCRYPTION_KEY_B64="$BACKUP_ENCRYPTION_KEY_B64" \
  node "$script_dir/backup-crypto.mjs" decrypt <"$backup_file" |
  "${compose[@]}" exec -T postgres psql "$restore_migration_url" -v ON_ERROR_STOP=1 >/dev/null

"${compose[@]}" exec -T postgres psql "$restore_migration_url" -v ON_ERROR_STOP=1 \
  -c 'ALTER SCHEMA public OWNER TO uneventful_migrator; GRANT USAGE ON SCHEMA public TO uneventful_app;' >/dev/null
"${compose[@]}" exec -T postgres psql "$restore_migration_url" -v ON_ERROR_STOP=1 \
  <"$repo_root/apps/api/prisma/grant-app-privileges.sql" >/dev/null

after_counts="$("${compose[@]}" exec -T postgres psql "$restore_app_url" -Atc \
  "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM events), (SELECT count(*) FROM rsvps)")"
if [ "$before_counts" != "$after_counts" ]; then
  echo "Restored database row counts differ from the source." >&2
  exit 1
fi

"${compose[@]}" exec -T postgres psql "$restore_app_url" -v ON_ERROR_STOP=1 \
  -c 'SELECT 1' >/dev/null
"${compose[@]}" exec -T postgres psql "$restore_app_url" -v ON_ERROR_STOP=1 \
  <"$repo_root/apps/api/prisma/verify-constraints.sql" >/dev/null

echo "Encrypted backup restored; users/events/RSVP counts match and app-role constraints passed."
