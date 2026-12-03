# Leaked secret

1. Treat the credential as compromised; do not reproduce it in a ticket, log,
   chat, or shell history. Record only its name, environment, and discovery
   time in the restricted incident record.
2. Identify dependent services from `docs/deployment/secrets.md`. Create a
   replacement in the secret manager without overwriting the old value.
3. Deploy the new value to a canary and verify health and the affected
   integration. For keys with a verification key ring, retain the previous
   public key only for its documented acceptance window.
4. Roll out to all instances, verify telemetry and service behavior, then
   revoke the leaked credential at its issuer. For push encryption keys,
   complete and verify re-encryption before retiring the old key.
5. Search access/audit records for suspicious use without copying secret
   values into search results. Revoke impacted sessions when appropriate.
6. Follow the incident-response runbook and have privacy/legal assess
   notification requirements.
