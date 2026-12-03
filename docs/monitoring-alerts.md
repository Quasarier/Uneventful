# Monitoring and alerting

The API exposes `/api/v1/metrics` only to a collector with the configured
`METRICS_BEARER_TOKEN`. Keep the endpoint on a private network where possible;
store the scrape credential in a secret file/secret manager integration, never
in a scrape label, dashboard URL, or source-controlled configuration. The
metrics use bounded route templates and fixed label values. Do not add user,
event, email, IP, token, or free-form labels.

The following Prometheus rules assume scraping every 30 seconds. Tune thresholds
only after recording a baseline for a full campus event cycle; page on sustained
conditions rather than a single scrape.

```yaml
groups:
  - name: campuspulse-security-and-reliability
    rules:
      - alert: CampusPulseLoginFailureSpike
        expr: sum(rate(uneventful_failed_logins_total[5m])) > 5
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: Google login failures are elevated
          description: More than five failed callbacks per second sustained for five minutes.

      - alert: CampusPulseForbiddenProbeSpike
        expr: sum(rate(uneventful_http_forbidden_total[5m])) > 10
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: Forbidden responses are elevated
          description: Review bounded route-level counts and the security event log.

      - alert: CampusPulseMaskedNotFoundProbeSpike
        expr: sum(rate(uneventful_masked_404_total[5m])) > 25
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: Masked not-found responses are elevated
          description: Check for resource-enumeration behavior without exposing client identifiers.

      - alert: CampusPulseUnusualAdminActivity
        expr: sum(increase(uneventful_admin_actions_total[10m])) > 40
        for: 2m
        labels:
          severity: warning
        annotations:
          summary: Administrator mutations are unusually frequent
          description: Verify the activity with the append-only audit log.

      - alert: CampusPulseQueueBacklog
        expr: sum(uneventful_queue_jobs{state=~"waiting|delayed"}) > 100 or sum(uneventful_outbox_pending) > 100
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: A background queue or outbox is backing up
          description: Inspect worker health, provider availability, and dead-letter counts.

      - alert: CampusPulseNotificationDeadLetters
        expr: increase(uneventful_notification_dead_letters_total[15m]) > 0
        for: 1m
        labels:
          severity: warning
        annotations:
          summary: A notification entered the dead-letter state
          description: Inspect the delivery failure category; do not copy recipient data into the alert.

      - alert: CampusPulseHighServerErrorRate
        expr: sum(rate(uneventful_http_server_errors_total[5m])) / clamp_min(sum(rate(uneventful_http_requests_total[5m])), 1) > 0.02
        for: 5m
        labels:
          severity: page
        annotations:
          summary: HTTP 5xx rate is above two percent
          description: Correlate with request logs using correlation IDs; logs do not include request bodies.

      - alert: CampusPulseReadinessFailure
        expr: probe_success{job="campuspulse-readiness"} == 0
        for: 2m
        labels:
          severity: page
        annotations:
          summary: CampusPulse readiness check is failing
          description: Verify API, database, Redis, and deployment health from the monitoring network.

      - alert: CampusPulseCertificateExpiry
        expr: (probe_ssl_earliest_cert_expiry{job="campuspulse-https"} - time()) < 14 * 24 * 60 * 60
        for: 15m
        labels:
          severity: warning
        annotations:
          summary: CampusPulse TLS certificate expires within fourteen days
          description: Renew and verify the certificate before its expiry.
```

The login, 403, masked-404, and admin thresholds above are initial operational
guardrails, not security boundaries. Rate limits remain enforced in the API.
Set readiness checks from outside the application process, and check the public
HTTPS origin from at least two independent locations. Alert on missed checks,
TLS validity, and certificate expiry. Route pages to the on-call rotation and
warnings to the security/operations queue. Keep alerts free of labels derived
from request values.

The API emits a rate-limited `security.denied_access_probe` structured event
for repeated denied-access probing. It intentionally excludes client IP and
resource identifiers. Correlate the event's request correlation ID with the
bounded request logs; use edge/WAF telemetry for source attribution under the
approved retention policy.
