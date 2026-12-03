# Edge and environment controls

These settings are requirements for a Cloudflare deployment or an equivalent
edge provider. Apply them independently in staging and production and review
the provider’s change log after each ruleset update.

## Edge baseline

- Use TLS 1.2 or newer at the edge and strict TLS from edge to origin. Redirect
  HTTP to HTTPS before application routes. Enable HSTS only after verifying all
  campus subdomains are HTTPS; start with a short `max-age`, then increase it.
- Enable the provider-managed OWASP Core Ruleset and protocol/anomaly rules.
  Block known malicious traffic, exploit patterns, invalid HTTP methods, and
  malformed request bodies. Begin new custom rules in log mode, then promote
  reviewed rules to block mode.
- Rate limit login/OAuth initiation and callback, ticket scans, RSVP mutations,
  report creation, data exports, uploads, and administrative APIs. Match by
  route and trusted client IP; do not log or key rules on email, ticket token,
  or other request-body values.
- Apply bot controls and challenge suspicious anonymous traffic, but avoid
  challenge behavior that breaks OAuth callbacks, signed upload forms, and
  authenticated Socket.IO WebSocket upgrades.
- Restrict WebSocket upgrades to the authenticated realtime path and expected
  HTTPS origin. Apply connection and request-rate controls at the edge in
  addition to API-side limits.
- Configure edge request-body size limits consistent with the API’s upload
  limits; reject unsupported methods and malformed content types.
- Set security headers at the application or edge consistently. Validate
  Content-Security-Policy, Referrer-Policy, Permissions-Policy, frame denial,
  and HSTS with browser tests and the ZAP baseline scan.

## Origin lockdown

The origin firewall/security group must accept HTTPS only from the edge
provider or the managed load balancer. Prefer authenticated origin pulls or
mutual TLS where supported. Do not expose PostgreSQL or Redis to public or
campus client networks. Do not trust `X-Forwarded-For` from arbitrary sources.
Set `TRUST_PROXY_HOPS` to the actual verified topology documented in
[infrastructure.md](./infrastructure.md), and ensure the last trusted proxy
overwrites or normalizes forwarding headers.

## Staging versus production

Staging and production use separate accounts/projects, DNS zones or hostnames,
OAuth clients and redirect URIs, databases, Redis instances, S3 buckets and
KMS keys, email identities, secrets, signing keys, backup destinations, and
monitoring channels. Staging cannot assume production IAM roles. Production
data cannot be copied to staging. Use synthetic data or a documented,
irreversible anonymization pipeline.

Production deploys require a protected environment with named reviewers,
MFA-backed operator access, immutable image references, and a reviewed
rollback plan. Keep the manual deployment workflow disabled until the
organization configures and tests the required environment, origin firewall,
known-host fingerprints, and platform secret integration.

## Uptime checks

Run an external HTTPS availability check against the public readiness route at
least once per minute from two independent regions. Alert after three
consecutive failures; use the API readiness route for service health, not an
unauthenticated diagnostics endpoint. Monitor certificate expiry at 30, 14,
and 7 days, with escalation at 7 days. Keep synthetic OAuth checks separate
from real user accounts and never record authorization codes or tokens.
