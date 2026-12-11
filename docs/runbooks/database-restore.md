# Database restore

1. Declare the incident and select the most recent known-good encrypted backup
   and WAL archive. Verify the backup encryption key is available in the
   secret manager; never place it beside the backup artifact.
2. Before replacing the source database, capture its account-deletion
   tombstones to a restricted file outside the backup and restore locations:

   ```sh
   RESTORE_DATABASE_URL="$MIGRATION_DATABASE_URL" \
     node scripts/replay-deletion-tombstones --file "$SECURE_DIR/deletions.txt" --capture
   ```

   The file contains only deleted-user UUIDs, one per line. Store it in the
   approved encrypted incident/continuity location, separately from database
   backups. Preserve it until the restore is accepted. If the source database
   is unavailable, obtain the equivalent tombstone feed from the approved
   independent deletion ledger; do not infer an empty feed.

3. Provision an isolated, private restore target. Do not point the application
   at it until restore validation is complete.
4. Run `scripts/backup-postgres.sh restore <encrypted-backup>` using the
   approved restore identity and set `RESTORE_DELETION_TOMBSTONES_FILE` to
   the separately retained tombstone file. The restore command refuses to
   start if the file is absent, unreadable, empty, or malformed. After the
   database restore, it runs a read-only replay dry run and then applies the
   tombstones; it reports success only after both steps succeed. Keep the
   application offline until replay and restore validation finish.

   For an explicit operator-reviewed replay outside the wrapper, preserve
   the same dry-run-before-apply sequence:

   ```sh
   RESTORE_DATABASE_URL="$RESTORED_MIGRATION_DATABASE_URL" \
     node scripts/replay-deletion-tombstones --file "$SECURE_DIR/deletions.txt"
   RESTORE_DATABASE_URL="$RESTORED_MIGRATION_DATABASE_URL" \
     node scripts/replay-deletion-tombstones --file "$SECURE_DIR/deletions.txt" --apply
   ```

   The restore URL must use `sslmode=verify-full` and the configured database
   CA bundle. Replay is idempotent; after interruptions, rerun replay and
   require zero users needing anonymization before proceeding. Never use an
   empty tombstone file as a substitute for an unavailable independent feed.

5. Verify migrations, application-role privileges, readiness, and critical
   workflows. Obtain incident commander approval before switching traffic.
6. Retain the original evidence under the approved retention schedule and
   destroy temporary restore databases after the incident review.
