# Database restore

1. Declare the incident and select the most recent known-good encrypted backup
   and WAL archive. Verify the backup encryption key is available in the
   secret manager; never place it beside the backup artifact.
2. Provision an isolated, private restore target. Do not point the application
   at it until restore validation is complete.
3. Run `scripts/backup-postgres.sh restore <encrypted-backup>` using the
   approved restore identity. Verify database constraints and expected
   row-count ranges with `scripts/test-postgres-backup-restore.sh` or the
   deployment-specific integrity checks.
4. Replay account-deletion/anonymization tombstones recorded after the
   snapshot, as required by the privacy retention policy.
5. Verify migrations, application-role privileges, readiness, and critical
   workflows. Obtain incident commander approval before switching traffic.
6. Retain the original evidence under the approved retention schedule and
   destroy temporary restore databases after the incident review.
