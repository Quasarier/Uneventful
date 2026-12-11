#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
real_node="$(command -v node || command -v node.exe || true)"
if [ -z "$real_node" ]; then
  echo "Node.js is required for the restore contract test." >&2
  exit 1
fi

temporary_dir="$(mktemp -d)"
trap 'rm -rf "$temporary_dir"' EXIT
mkdir -p "$temporary_dir/bin"
trace_file="$temporary_dir/trace"
backup_file="$temporary_dir/backup.enc"
tombstone_file="$temporary_dir/deletions.txt"
key_b64="$("$real_node" -e 'process.stdout.write(Buffer.alloc(32, 7).toString("base64"))')"
printf 'SELECT 1;\n' |
  BACKUP_ENCRYPTION_KEY_B64="$key_b64" "$real_node" "$script_dir/backup-crypto.mjs" encrypt \
    >"$backup_file"
printf '8f5bdfe6-a5f6-4d4a-9c5e-2a7f1a572123\n' >"$tombstone_file"

cat >"$temporary_dir/bin/node" <<'NODE'
#!/usr/bin/env bash
set -Eeuo pipefail
if [ "$#" -eq 0 ]; then
  exit 0
fi
case "$1" in
  -e)
    printf '32'
    ;;
  -)
    "$REAL_NODE" "$@"
    ;;
  */backup-crypto.mjs)
    "$REAL_NODE" "$@"
    ;;
  */replay-deletion-tombstones)
    printf 'replay:%s\n' "${4:-}" >>"$RESTORE_TEST_TRACE_FILE"
    if [ "${RESTORE_TEST_FAIL_DRY_RUN:-0}" = 1 ] && [ "${4:-}" = --dry-run ]; then
      exit 23
    fi
    ;;
  *)
    "$REAL_NODE" "$@"
    ;;
esac
NODE
cat >"$temporary_dir/bin/psql" <<'PSQL'
#!/usr/bin/env bash
set -Eeuo pipefail
printf 'psql\n' >>"$RESTORE_TEST_TRACE_FILE"
cat >/dev/null
if [ "${RESTORE_TEST_FAIL_PSQL:-0}" = 1 ]; then
  exit 24
fi
PSQL
chmod +x "$temporary_dir/bin/node" "$temporary_dir/bin/psql"
export REAL_NODE="$real_node"
export RESTORE_TEST_TRACE_FILE="$trace_file"
export PATH="$temporary_dir/bin:$PATH"
export BACKUP_ENCRYPTION_KEY_B64="$key_b64"
export RESTORE_DATABASE_URL='postgresql://restore:restore@db.example.test:5432/campus?sslmode=verify-full&sslrootcert=/tmp/db-ca.pem'
export DATABASE_TLS_CA_CERT_PATH='/tmp/db-ca.pem'

set +e
RESTORE_DELETION_TOMBSTONES_FILE= \
  bash "$script_dir/backup-postgres.sh" restore "$backup_file" \
  >"$temporary_dir/missing.stdout" 2>"$temporary_dir/missing.stderr"
missing_status=$?
set -e
if [ "$missing_status" -ne 2 ] || [ -s "$trace_file" ]; then
  echo "Restore did not fail closed before database access when tombstones were missing." >&2
  exit 1
fi

export RESTORE_DELETION_TOMBSTONES_FILE="$tombstone_file"
export RESTORE_TEST_FAIL_DRY_RUN=1
set +e
bash "$script_dir/backup-postgres.sh" restore "$backup_file" \
  >"$temporary_dir/dry-run.stdout" 2>"$temporary_dir/dry-run.stderr"
dry_run_status=$?
set -e
if [ "$dry_run_status" -eq 0 ] || [ "$(cat "$trace_file")" != $'psql\nreplay:--dry-run' ]; then
  echo "Restore did not stop when the tombstone dry run failed." >&2
  exit 1
fi

: >"$trace_file"
unset RESTORE_TEST_FAIL_DRY_RUN
bash "$script_dir/backup-postgres.sh" restore "$backup_file" \
  >"$temporary_dir/success.stdout" 2>"$temporary_dir/success.stderr"
if [ "$(cat "$trace_file")" != $'psql\nreplay:--dry-run\nreplay:--apply' ]; then
  echo "Restore did not complete dry-run and tombstone apply in order." >&2
  exit 1
fi

echo "Restore wrapper requires a tombstone file and completes dry-run/apply before success."
