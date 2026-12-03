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
compose=(docker compose --project-name "$project_name" --env-file "$env_file" --file "$repo_root/compose.prod-like.yml")

set -a
source "$env_file"
set +a

backup_file="$(mktemp)"
trap 'rm -f "$backup_file"; "${compose[@]}" exec -T postgres dropdb --if-exists -U "$POSTGRES_USER" "$restore_database" >/dev/null 2>&1 || true' EXIT

before_counts="$("${compose[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \
  "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM events), (SELECT count(*) FROM rsvps)")"

"${compose[@]}" exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl --format=plain |
  BACKUP_ENCRYPTION_KEY_B64="$BACKUP_ENCRYPTION_KEY_B64" node "$script_dir/backup-crypto.mjs" encrypt >"$backup_file"
chmod 600 "$backup_file"

"${compose[@]}" exec -T postgres createdb -U "$POSTGRES_USER" "$restore_database"
BACKUP_ENCRYPTION_KEY_B64="$BACKUP_ENCRYPTION_KEY_B64" \
  node "$script_dir/backup-crypto.mjs" decrypt <"$backup_file" |
  "${compose[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$restore_database" -v ON_ERROR_STOP=1 >/dev/null

"${compose[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$restore_database" -v ON_ERROR_STOP=1 \
  -c 'ALTER SCHEMA public OWNER TO uneventful_migrator; GRANT USAGE ON SCHEMA public TO uneventful_app;' >/dev/null
"${compose[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$restore_database" -v ON_ERROR_STOP=1 \
  <"$repo_root/apps/api/prisma/grant-app-privileges.sql" >/dev/null

after_counts="$("${compose[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$restore_database" -Atc \
  "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM events), (SELECT count(*) FROM rsvps)")"
if [ "$before_counts" != "$after_counts" ]; then
  echo "Restored database row counts differ from the source." >&2
  exit 1
fi

"${compose[@]}" exec -T postgres psql -U uneventful_app -d "$restore_database" -v ON_ERROR_STOP=1 \
  -c 'SELECT 1' >/dev/null
"${compose[@]}" exec -T postgres psql -U uneventful_app -d "$restore_database" -v ON_ERROR_STOP=1 \
  <"$repo_root/apps/api/prisma/verify-constraints.sql" >/dev/null

echo "Encrypted backup restored; users/events/RSVP counts match and app-role constraints passed."
