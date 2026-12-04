#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [ "$#" -ne 2 ] || ! [[ "$1" =~ ^(backup|restore)$ ]]; then
  echo "Usage: $0 backup|restore BACKUP_FILE" >&2
  exit 2
fi

mode="$1"
backup_file="$2"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

validate_database_tls() {
  local connection_url="$1"
  TLS_DATABASE_URL="$connection_url" \
    DATABASE_TLS_CA_CERT_PATH="${DATABASE_TLS_CA_CERT_PATH:-}" \
    node <<'NODE'
const { X509Certificate } = require('node:crypto');
const { readFileSync } = require('node:fs');
const connectionString = process.env.TLS_DATABASE_URL;
const caPath = process.env.DATABASE_TLS_CA_CERT_PATH;
const url = new URL(connectionString);
if (
  !['postgres:', 'postgresql:'].includes(url.protocol) ||
  url.searchParams.get('sslmode') !== 'verify-full' ||
  !caPath ||
  url.searchParams.get('sslrootcert') !== caPath
) {
  throw new Error('Database URL must use sslmode=verify-full and the configured CA bundle.');
}
const bundle = readFileSync(caPath, 'utf8');
const certificates = [...bundle.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)];
if (!certificates.length || certificates.some(([pem]) => !new X509Certificate(pem).ca)) {
  throw new Error('Configured database CA path must contain valid PEM CA certificates.');
}
NODE
}

if [ -z "${BACKUP_ENCRYPTION_KEY_B64:-}" ] ||
  [ "$(node -e 'process.stdout.write(String(Buffer.from(process.env.BACKUP_ENCRYPTION_KEY_B64 || "", "base64").length))')" != "32" ]; then
  echo "BACKUP_ENCRYPTION_KEY_B64 must encode exactly 32 random bytes." >&2
  exit 2
fi

if [ "$mode" = backup ]; then
  if [ -z "${BACKUP_DATABASE_URL:-}" ]; then
    echo "BACKUP_DATABASE_URL is required for a backup." >&2
    exit 2
  fi
  validate_database_tls "$BACKUP_DATABASE_URL"
  temporary_file="${backup_file}.partial-$$"
  trap 'rm -f "$temporary_file"' EXIT
  pg_dump --no-owner --no-acl --format=plain "$BACKUP_DATABASE_URL" |
    node "$script_dir/backup-crypto.mjs" encrypt >"$temporary_file"
  chmod 600 "$temporary_file"
  mv -- "$temporary_file" "$backup_file"
  trap - EXIT
  echo "Encrypted database backup written."
else
  if [ -z "${RESTORE_DATABASE_URL:-}" ] || [ ! -f "$backup_file" ]; then
    echo "RESTORE_DATABASE_URL and an existing backup file are required." >&2
    exit 2
  fi
  validate_database_tls "$RESTORE_DATABASE_URL"
  node "$script_dir/backup-crypto.mjs" decrypt <"$backup_file" |
    psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1
  echo "Database restore completed."
fi
