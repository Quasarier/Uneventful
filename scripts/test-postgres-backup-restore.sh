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
compose_env_file="$env_file"
compose_repo_root="$repo_root"
if command -v cygpath >/dev/null 2>&1; then
  compose_env_file="$(cygpath -m "$env_file")"
  compose_repo_root="$(cygpath -m "$repo_root")"
fi
compose=(docker compose --project-name "$project_name" --env-file "$compose_env_file" --file "$compose_repo_root/compose.prod-like.yml")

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
tombstone_work_dir="$(mktemp -d)"
tombstone_user_id=''
script_mount="$script_dir/replay-deletion-tombstones"
if command -v cygpath >/dev/null 2>&1; then
  tombstone_work_mount="$(cygpath -m "$tombstone_work_dir")"
  script_mount="$(cygpath -m "$script_mount")"
else
  tombstone_work_mount="$tombstone_work_dir"
fi
cleanup() {
  status=$?
  trap - EXIT INT TERM
  rm -f "$backup_file" "$tombstone_work_dir/input.txt" "$tombstone_work_dir/deletions.txt"
  rmdir "$tombstone_work_dir" 2>/dev/null || true
  "${compose[@]}" exec -T postgres psql "$postgres_admin_url" \
    -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$restore_database\"" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

run_tombstone_script() {
  local database_url="$1"
  local file_name="$2"
  local mode="$3"
  MSYS_NO_PATHCONV=1 "${compose[@]}" run --rm --no-deps -T \
    -v "$script_mount:/app/replay-deletion-tombstones:ro" \
    -v "$tombstone_work_mount:/tmp/tombstones:rw" \
    -e "RESTORE_DATABASE_URL=$database_url" \
    --entrypoint node api \
    /app/replay-deletion-tombstones --file "/tmp/tombstones/$file_name" "$mode"
}

before_counts="$("${compose[@]}" exec -T postgres psql "$source_app_url" -Atc \
  "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM events), (SELECT count(*) FROM rsvps)")"
tombstone_user_id="$("${compose[@]}" exec -T postgres psql "$source_app_url" -Atc \
  "SELECT id FROM users WHERE is_active = TRUE AND deleted_at IS NULL AND role = 'STUDENT' ORDER BY id LIMIT 1")"
if ! [[ "$tombstone_user_id" =~ ^[0-9a-fA-F-]{36}$ ]]; then
  echo "Could not select an active test account for tombstone replay." >&2
  exit 1
fi

"${compose[@]}" exec -T -e "BACKUP_DATABASE_URL=$source_migration_url" postgres sh -ec \
  'pg_dump --no-owner --no-acl --format=plain "$BACKUP_DATABASE_URL"' |
  BACKUP_ENCRYPTION_KEY_B64="$BACKUP_ENCRYPTION_KEY_B64" node "$script_dir/backup-crypto.mjs" encrypt >"$backup_file"
chmod 600 "$backup_file"

printf '%s\n' "$tombstone_user_id" >"$tombstone_work_dir/input.txt"
chmod 600 "$tombstone_work_dir/input.txt"
run_tombstone_script "$source_migration_url" input.txt --apply
run_tombstone_script "$source_migration_url" deletions.txt --capture

"${compose[@]}" exec -T postgres psql "$postgres_admin_url" -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE \"$restore_database\" OWNER uneventful_migrator" >/dev/null
BACKUP_ENCRYPTION_KEY_B64="$BACKUP_ENCRYPTION_KEY_B64" \
  node "$script_dir/backup-crypto.mjs" decrypt <"$backup_file" |
  "${compose[@]}" exec -T postgres psql "$restore_migration_url" -v ON_ERROR_STOP=1 >/dev/null

"${compose[@]}" exec -T postgres psql "$restore_migration_url" -v ON_ERROR_STOP=1 \
  -c 'ALTER SCHEMA public OWNER TO uneventful_migrator; GRANT USAGE ON SCHEMA public TO uneventful_app;' >/dev/null
"${compose[@]}" exec -T postgres psql "$restore_migration_url" -v ON_ERROR_STOP=1 \
  <"$repo_root/apps/api/prisma/grant-app-privileges.sql" >/dev/null

restored_active="$("${compose[@]}" exec -T postgres psql "$restore_app_url" -Atc \
  "SELECT is_active AND deleted_at IS NULL FROM users WHERE id = '$tombstone_user_id'::uuid")"
if [ "$restored_active" != "t" ]; then
  echo "The older backup did not restore the expected undeleted test account." >&2
  exit 1
fi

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

run_tombstone_script "$restore_migration_url" deletions.txt --dry-run
run_tombstone_script "$restore_migration_url" deletions.txt --apply
replay_token_version="$("${compose[@]}" exec -T postgres psql "$restore_app_url" -Atc \
  "SELECT token_version FROM users WHERE id = '$tombstone_user_id'::uuid")"
run_tombstone_script "$restore_migration_url" deletions.txt --apply
replay_token_version_after="$("${compose[@]}" exec -T postgres psql "$restore_app_url" -Atc \
  "SELECT token_version FROM users WHERE id = '$tombstone_user_id'::uuid")"
if [ "$replay_token_version" != "$replay_token_version_after" ]; then
  echo "Replaying deletion tombstones more than once changed the anonymized account." >&2
  exit 1
fi

anonymized="$("${compose[@]}" exec -T postgres psql "$restore_app_url" -Atc \
  "SELECT email = 'deleted+' || id::text || '@privacy.invalid'
      AND google_subject = 'sha256:' || encode(digest(convert_to('deleted:' || id::text, 'UTF8'), 'sha256'), 'hex')
      AND first_name = 'Deleted' AND last_name = 'User' AND avatar_url IS NULL
      AND role = 'STUDENT' AND NOT is_active AND deleted_at IS NOT NULL
      AND deletion_requested_at IS NULL
   FROM users WHERE id = '$tombstone_user_id'::uuid")"
if [ "$anonymized" != "t" ]; then
  echo "Deletion tombstone replay did not re-anonymize the restored account." >&2
  exit 1
fi

echo "Encrypted backup restored; row counts, app-role constraints, tombstone replay, and replay idempotency passed."
