# Suspected data-export abuse

1. Disable the affected export route or revoke the actor's access if abuse is
   active. Preserve the export audit record and request correlation IDs.
2. Identify the export's scope, actor authorization, re-authentication time,
   and rate-limit history from audit metadata and bounded metrics. Avoid
   collecting the exported file into the incident record.
3. Revoke the actor's sessions if credentials may be compromised. Do not
   delete audit evidence.
4. Have privacy/legal determine the affected data subjects and notification
   requirements using the restricted export artifact, if retained.
5. Restore the route only after access checks, field allowlists, no-store
   behavior, and rate limits have been validated in staging.
