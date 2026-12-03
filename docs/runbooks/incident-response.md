# Security incident response

Use the institution's incident command process and preserve the applicable
legal, privacy, and records-retention requirements. Do not paste credentials,
personal data, request bodies, or unredacted logs into chat or tickets.

## Detect and declare

1. Record the alert, first-observed time, affected environment, and incident
   commander in the restricted incident record.
2. Confirm scope using correlation IDs, bounded metrics, edge/WAF events, and
   append-only audit records. Preserve source evidence before changing state.
3. Assign an incident severity and notify the security, operations, privacy,
   and communications contacts according to campus policy.

## Contain

1. Restrict affected routes or integrations at the edge when safe; preserve
   health and incident-response access.
2. Revoke compromised credentials and sessions using the relevant runbook.
   For global session revocation, use the guarded
   `scripts/force-logout-all.sh --confirm-force-logout-all` command and inject
   `FORCE_LOGOUT_EXPECTED_DATABASE_URL` from the protected operator
   environment. It must exactly match `DATABASE_URL`; keep both values out of
   command-line arguments and logs.
3. Disable abusive notification, upload, or export capabilities as needed,
   while keeping the change reversible and recorded.

## Eradicate and recover

1. Remove the exploited condition and rotate impacted credentials using the
   staged procedures in `docs/deployment/secrets.md`.
2. Deploy through the protected staging path, run readiness and smoke checks,
   then release incrementally with rollback available.
3. Restore data only through the encrypted restore runbook. Reapply deletion
   tombstones before allowing user traffic.

## Notify and review

The privacy/legal office determines notification obligations, recipients, and
deadlines. Do not independently contact affected users before that review.
Record decisions, evidence references, containment actions, and recovery
validation in the restricted incident record.

## Post-incident review template

- Incident identifier and dates:
- Incident commander and responders:
- Summary and confirmed scope:
- Detection source and time-to-detect:
- Containment timeline:
- Root cause and contributing conditions:
- Data or accounts affected (restricted appendix only):
- Credentials rotated and sessions revoked:
- Recovery checks and evidence:
- Notifications reviewed by privacy/legal:
- Follow-up owner, action, and due date:
- Lessons for monitoring, tests, and runbooks:
