# Notification spam

1. Pause the affected delivery queue or provider integration while preserving
   queue state and dead-letter evidence.
2. Identify the bounded queue and failure metrics, notification job type,
   and audit events. Do not put recipient addresses, push endpoints, or
   message bodies in incident logs.
3. Revoke compromised actor sessions and disable the abuse source using
   existing authorization and rate-limit controls.
4. Check provider quotas, duplicate job behavior, unsubscribe handling, and
   outbox idempotency before resuming workers.
5. Resume gradually, monitor failure/dead-letter counters, and notify
   privacy/legal if personal data or user preferences were exposed.
