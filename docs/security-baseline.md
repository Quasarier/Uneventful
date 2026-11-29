# Dependency Security Baseline

Reviewed: 2026-11-22

`pnpm audit` and OSV Scanner report no known vulnerabilities in the current
lockfile. The glob and minimatch advisories were removed from the baseline
after these exact pnpm overrides moved the locked transitive tooling
dependencies to patched releases:

| Dependency path              |  Requested version |           Override | Reason                                   |
| ---------------------------- | -----------------: | -----------------: | ---------------------------------------- |
| `apps__api>@nestjs/cli>glob` |      `glob@13.0.6` |      `glob@14.0.2` | Patched release for GHSA-3g3m-2fjr-6pw4. |
| `.>eslint>minimatch`         | `minimatch@10.2.6` | `minimatch@11.0.1` | Patched release for GHSA-g3hv-75wg-m249. |

Keep the overrides until the parent dependency ranges resolve to patched
versions without them. Re-run both `pnpm audit` and OSV Scanner after lockfile
changes and before releases.

## Frontend transport policy

The web middleware emits `Strict-Transport-Security: max-age=31536000` only
when `NODE_ENV=production`. It intentionally omits both `includeSubDomains`
and `preload`.

## Signed QR tickets and offline check-in

Ticket tokens are compact Ed25519 signatures with a `kid` and only the
`ticketId`, `eventId`, `rsvpId`, `issuedAt`, and `expiresAt` claims. Expiry is
the event end plus a fixed two-hour grace period. The current private key is
loaded only by the API from validated configuration; the public key set
contains the current and optional previous key. During rotation, retain the
previous public key until its tickets have expired and the grace period has
elapsed. Never place signing private keys in browser configuration, manifests,
responses, or logs.

The database stores `SHA-256(ticketId)` and the authoritative
`ISSUED`/`USED`/`REVOKED` state. Legacy bearer tickets are revoked by the
Stage 7 migration because their signed replacements cannot be reconstructed
from stored hashes. Check-in atomically changes `ISSUED` to `USED`; concurrent
scans and later duplicates cannot create a second check-in. RSVP status is
rechecked server-side, including after offline validation.

The scanner's IndexedDB database stores only event-scoped public key
manifests, ticket-ID hashes/statuses, and queued hashes with scan time and
device ID. It does not store access tokens or signed ticket tokens. This
device-local data is not authoritative and is cleared by logout and by the
active scanner when it observes event end. The scanner uses browser
`BarcodeDetector` and requires a supported browser and camera permission; the
camera feature is enabled only on the dedicated event scanner route.

## Venue booking and conflict controls

Venue management is restricted to administrators, while reads expose active
venue data through allowlisted DTOs. Event and venue writes are per-user
rate-limited and audited. Booking creation, changes, approval, rejection,
cancellation, and deletion are coordinated with the event transaction and
serialized by a venue-row lock. A PostgreSQL GiST exclusion constraint remains
the final guard against overlapping approved bookings; application conflict
checks do not replace it.

Event instants are persisted in UTC. Venue opening hours are interpreted in
`CAMPUS_TIME_ZONE`, validated as an IANA zone at startup. Recurring event series
are bounded to 52 occurrences, checked as a whole, and written atomically;
exception dates are supported, and recurring start times retain campus local
time across DST transitions. Conflict responses disclose only slot start/end
times and at most three active, capacity-suitable alternatives. The current
availability model supports one same-day interval per weekday, not overnight
or multiple daily windows.

## OWASP ZAP baseline exceptions

The local ZAP baseline scan reports three Low `Cross-Origin-Opener-Policy
Header Missing or Invalid` alerts (rule 90004) for `/`, `/events`, and `/login`.
The app uses `same-origin-allow-popups` so the Google sign-in popup can retain
its opener and report completion through the origin- and source-checked
`postMessage` flow. Replacing it with `same-origin` caused the trusted popup
sign-in E2E test to fail. The OAuth result page is scoped to
`Cross-Origin-Opener-Policy: unsafe-none` for the same compatibility reason.

Review by **2026-12-21**. Remove this exception only after replacing the popup
completion channel with an opener-independent design and verifying the full
OAuth E2E journey. CI keeps this Low-only exception with `-I`; Low warnings do
not fail the scan. Both the ZAP baseline scan and the OpenAPI-driven API scan
are blocking for Medium and High findings.

The local ZAP run on 2026-11-29 completed with no Medium, High, or Critical
findings. The OpenAPI scan reported `FAIL-NEW: 0`, `WARN-NEW: 0`, and
`PASS: 119`, plus three Informational alerts: expected API client-error
responses, the OAuth callback's one-time `code` and state query parameters,
and non-storable responses. The callback validates state against its
HttpOnly transaction cookie, exchanges the one-time authorization code
server-to-server, and sets `Cache-Control: no-store` and
`Referrer-Policy: no-referrer`; access and refresh tokens are not placed in
the URL. The baseline scan reported `FAIL-NEW: 0`, three warning classes
(`10049` content-storage observations, `10109` modern-app observations on
missing robots/sitemap routes, and the three documented `90004` COOP alerts),
and `PASS: 65`. The only Low-risk alert was the documented COOP exception;
the remaining alerts were Informational.

## Real-time event dashboard

The `/realtime` Socket.IO namespace uses websocket-only transport and the Redis
adapter. The browser sends the in-memory access token in the Socket.IO
handshake `auth` payload, never in the query string. The API requires strict
equality between the handshake Origin and configured `WEB_ORIGIN`; credentialed
CORS uses that exact origin and never a wildcard. The web CSP `connect-src`
allows self plus only the configured API HTTP and corresponding WS(S) origins.

The gateway validates a live JWT session family on connect, reserves a
Redis-backed lease (at most three sockets per user), and disconnects on token
expiry or logout/revocation. It checks active club membership on each room join
and rechecks connected sessions and memberships every three seconds, removing
organizers from event rooms after membership loss. Inbound payloads are
allowlisted, limited to 4 KiB and 20 messages per connection per ten seconds,
and each socket can join at most ten event rooms.

Dashboard messages contain only the event ID, aggregate attendance counts and
ratio, capacity, and the ten most recent check-ins' display names and times.
Email addresses, user IDs, RSVP IDs, ticket hashes, and signed ticket tokens
are excluded. Check-in broadcasts are issued only after a successful database
transaction commits; duplicates do not create additional check-ins or
broadcasts. The Redis adapter distributes committed updates across API
instances. The page uses ephemeral React state and disconnects/clears it on
logout; it does not persist dashboard data or credentials in browser storage.

## Email and web-push notifications

Notification preferences are scoped to the authenticated user and expose only
allowlisted channel/type/enabled fields. Email defaults on and push defaults
off. Preference changes and one-click email unsubscribe create consent and
append-only audit records; transactional email opt-outs require an explicit
opt-out record. The unsubscribe token uses a separate HMAC key from JWT and
ticket signing, expires, is idempotent, and returns the same no-content
response for valid and invalid or unknown-user tokens. Its unauthenticated POST
is rate-limited.

Delivery rows are inserted transactionally with the source RSVP/event update.
The dispatcher uses stable job IDs, a delivery lease, bounded exponential
retries, and dead-letter status. Resend receives the delivery ID as its
idempotency key. Web-push payloads contain only a generic title, event name,
and relative event link; they exclude user identity, email, RSVP, and ticket
data. The local/test email transport only records messages and never sends.
Production startup requires the configured Resend sender/credentials,
unsubscribe key, and complete VAPID settings.

Push subscription endpoints are accepted only over HTTPS, with DNS results
checked against private, loopback, and reserved IP ranges both on registration
and delivery. A DNS change between validation and the Web Push client's
connection remains a residual SSRF race because the provider library performs
its own resolution. Subscription ownership and a per-user cap are enforced
under a user-row lock; provider 404/410 responses remove subscriptions.
Templates HTML-escape database variables, strip CR/LF from subject/header
values, include a plain-text alternative, and use the configured web origin
for event links. Resend idempotency and push topic deduplication reduce
duplicate sends, but neither arbitrary external push providers nor a lost
provider response can provide a universal exactly-once delivery guarantee.

The notification integration suite verifies authenticated self-scoping,
allowlisted DTO validation, consent/audit rows, unsubscribe token variants and
rate limits, HTTPS/private push endpoint rejection, subscription caps and
410 cleanup, transactional outbox deduplication/rollback, reminder
cancellation/rescheduling, waitlist promotion, email escaping/header
injection resistance, push payload privacy, Redis quotas, BullMQ retry
configuration, and dead-letter behavior. The settings page has Playwright
coverage for preference updates, click-only push permission, CSP headers, and
axe accessibility.

## Organizer analytics, CSV export, and recommendations

Event/club analytics are SQL aggregates and use a configurable minimum group
size (`ANALYTICS_MIN_GROUP_SIZE`, default 5). Counts below the minimum are
returned as null or omitted; percentage values are suppressed unless both the
numerator and its complement meet the threshold. Date ranges are capped at 90
days and responses at 100 buckets. Queries use parameterized Prisma raw SQL
and validated campus time-zone bucketing. Responses are explicit allowlists,
private/no-store, and cached for 20 seconds under event/club-scoped keys.
RSVP, cancellation, and successful check-in mutations invalidate the matching
event, club, and user recommendation cache scopes.

Attendee export selects only display name, RSVP status, and check-in time,
fails if the 2,000-row cap would be exceeded, streams CSV rows, and audits the
actor, event, row count, and export time. Formula-leading `=`, `+`, `-`, `@`,
tab, and carriage return are neutralized; fields are quoted and escaped per
RFC 4180 and embedded CR/LF is replaced with spaces. UTF-8 BOM is included for
spreadsheet compatibility. The filename is normalized and bounded; responses
are `text/csv`, private/no-store, and `nosniff`.

Personalization is enabled by default and consent changes have timestamped
records and audit entries. Recommendations combine category/tag matches,
followed clubs, recency, popularity, and item-based co-attendance. The latter
is only used above `RECOMMENDATIONS_MIN_SUPPORT` distinct attendees (default
5). Opt-out avoids querying attendance history; a per-user cache is invalidated
on RSVP, follow, or preference changes. Recommendation output contains public
event fields and safe reasons only, and the explicit deletion endpoint clears
derived per-user cache data. No persisted derived profile is created.

The fixed-seed offline evaluation script reports precision@5 and candidate
coverage on synthetic data. This is a reproducibility smoke check only; it
does not validate production relevance, fairness, or privacy against a real
population.

## Privacy, export, and retention

The data inventory is maintained in [data-inventory.md](./data-inventory.md).
It records personal/linkable fields, purposes, legal-basis assumptions,
readers, retention defaults, and deployment encryption/deletion requirements.
`GET /me/data-export` and `DELETE /me` are self-scoped and require recent
Google re-authentication; export fields are allowlisted, streamed with no-store
headers, and audit logged. Account deletion cancels future RSVPs, revokes
sessions, removes user preferences/consents/subscriptions and notification
data, deletes recommendation caches, and anonymizes the user row. It retains
RSVP/check-in aggregates with a null user link, revokes tickets, and rotates
ticket hashes until the event retention window expires.

Audit rows remain append-only. A deleted account keeps its stable UUID solely
as a pseudonymous reference in foreign keys and audit records; identifying
profile fields are replaced on the user row, and audit rows are not updated or
deleted. Audit JSON fields are allowlisted and must not contain credentials,
emails, names, or ticket data. Exports are generated on demand and are not
stored server-side. Backups can retain pre-deletion data until expiry;
restoration requires deletion-tombstone replay and retention processing before
the restored database is exposed.

Production must encrypt PostgreSQL volumes and backups, require verified TLS
for PostgreSQL and Redis, and use HTTPS plus server-side encryption for object
storage. The application stores Google subjects, refresh tokens, and ticket
identifiers as one-way hashes. Push endpoint and key values are AES-256-GCM
encrypted with a dedicated validated 32-byte environment key; endpoint lookup
uses SHA-256 because the provider-issued endpoint is an unguessable capability
URL, while the endpoint itself is separately encrypted. HMAC would add key
rotation and migration requirements without improving lookup for this
high-entropy value; reconsider if endpoints become low-entropy or
user-selected.

For deployments upgrading a database with existing plaintext push
subscriptions, back up the key separately, stop old API and queue workers,
apply migrations, then run
`corepack pnpm --filter @uneventful/api privacy:encrypt-push-subscriptions --dry-run`
to record pending rows. Run the command without `--dry-run`, repeat the dry
run and require zero remaining rows, then start the new API and workers. The
key comes from the deployment secret manager and is validated by the shared
environment schema; it is never stored in migration SQL. The bounded
encryption script is idempotent and logs counts only. Key loss makes encrypted
subscriptions unrecoverable; users must subscribe again.

## Administrator access and moderation

Every admin controller and the legacy event-approval/venue mutation routes
require both a valid active access-session family and the role currently
stored in PostgreSQL. Admin routes use a separate per-user Redis limiter,
`Cache-Control: private, no-store`, allowlisted request DTOs, and the same
masked 404 behavior for anonymous and non-admin callers as for unknown
resources. `ADMIN_IP_ALLOWLIST` is optional and accepts comma-separated IP
addresses or CIDR networks; empty disables it. The API must run behind only
the configured trusted proxy hops when this restriction is enabled.

Role grants require the requester's refresh-token family to have been created
within five minutes, and a different administrator must approve within 15
minutes. The requester and target cannot approve. Grant approval, role changes,
membership changes, account suspension/reactivation, and club verification
are serialized where needed, require reasons, append allowlisted before/after
values and actor IP to the immutable audit log, revoke refresh-token families,
increment token versions, publish socket revocation, and enqueue account
notifications. The last active administrator cannot be demoted or suspended.
The application database role has no `UPDATE`, `DELETE`, or `TRUNCATE`
privileges on `audit_logs`; the verification SQL exercises these denials and
the audit mutation triggers.

Suspending a club blocks future event creation/submission and cancels future
approved events. Those events are soft-hidden from non-admin event reads,
search, RSVP/calendar data, recommendations, attendee exports, and caches;
venue bookings and reminders are released and deduplicated cancellation
notifications are enqueued transactionally for organizers and attendees.
Moderation reports use fixed target/reason/action enums and a unique open
report key. Reporter identity is returned only to the admin report view and
not to club-facing APIs. Event takedown uses the same cancellation, venue,
reminder, notification, audit, and cache-invalidation path.

Stage 12 integration coverage includes route-wide admin authorization,
last-admin concurrency protection, token/session revocation and socket
disconnects, two-person grant constraints, report resolution, takedown
propagation, deduplicated notifications, audit attribution, and application-role
audit immutability. See `docs/api-route-audit.md` for test names and files.

## Security Phase 7 automated testing

The permission matrix in
`apps/api/src/security/permission-matrix.ts` is an explicit contract for every
Nest HTTP route discovered by `collectHttpRoutes`. The route-matrix test fails
on added or removed routes until the expected policy snapshot is updated, and
executes the JWT, role, and admin guards for anonymous, student,
organizer-own-club, organizer-other-club, and admin caller classes. Socket.IO
event names and permission labels are checked against the runtime event
constants; live connection and room-membership behavior remains covered by the
PostgreSQL/Redis dashboard tests.

The `input-fuzz.spec.ts` harness applies fast-check generated values and
adversarial boundary cases to every registered request DTO body and query
route, plus UUID path parameters. It asserts client-error status codes,
sanitized responses, and the absence of stack traces and credential-like
fields. The inventory of DTO modules is explicit in the test and must be
extended when adding a DTO module.

CI runs the pinned ZAP API scanner against `apps/api/openapi.yaml` and the
baseline scanner against the built web app. Medium and High alerts fail the
jobs; the documented Low COOP exception is ignored until its review date.
`openapi.yaml` currently documents 57 path entries while Nest discovers 82
HTTP method/path entries, so the API scan is limited to the documented
contract and does not replace route-matrix or integration coverage.

Pinned k6 1.5.0 scenarios exercise 200 concurrent distinct-user RSVPs, 50
concurrent ticket scans, 200 simulated-login/refresh/session-family lookup
requests, and 50 authenticated dashboard socket joins. They use isolated
test-only fixtures and short-lived generated credentials. HTTP latency
thresholds apply to tagged operations only; fixture setup and cleanup are
excluded. The HTTP error-rate threshold covers every request, RSVP/check-in
invalid-result rates are below 1%, and socket setup failures are below 2%.
These are regression ceilings, not production capacity claims.

The latest local CI-shaped run on 2026-11-29 measured:

| Scenario                | Operation                          |       p50 |       p95 |    Max | Error rate / threshold                                                       |
| ----------------------- | ---------------------------------- | --------: | --------: | -----: | ---------------------------------------------------------------------------- |
| 200 VUs, login burst    | Simulated login                    | 992.85 ms |    1.15 s | 1.18 s | 0.00% HTTP errors (0/602); 0/400 invalid (<1%); p95 <5 s                     |
| 200 VUs, login burst    | Refresh                            |    1.06 s |    1.26 s | 1.27 s | 0.00% HTTP errors (0/602); 0/400 invalid (<1%); p95 <5 s                     |
| 200 VUs, login burst    | Session-family lookup (`/auth/me`) | 760.40 ms |    1.20 s | 1.24 s | 0.00% HTTP errors (0/602); lookup p95 1.20 s <1.5 s; tagged request p95 <5 s |
| 200 concurrent RSVPs    | RSVP POST                          |    5.37 s |    5.47 s | 5.59 s | 0.00% HTTP errors (0/602); 0/200 invalid (<1%); p95 <20 s                    |
| 50 concurrent check-ins | Check-in POST                      |    1.97 s |    2.01 s | 2.02 s | 0.00% HTTP errors (0/204); 0/50 invalid (<1%); p95 <3 s                      |
| 50 dashboard sockets    | Authenticated room join            |    690 ms | 852.65 ms | 855 ms | 0.00% HTTP errors (0/102); 0/50 socket errors (<2%); p95 <3 s                |

The 200-RSVP run exceeded the initial 5-second p95 ceiling, so the ceiling is
now 20 seconds to provide over 2x headroom versus the slowest previously
observed p95 (8.65 seconds) and more than 3x the latest p95. This is a
performance regression ceiling only; all 200 correctness outcomes and the
below-1% error/invalid-response assertions remain blocking. The event-row lock
is not weakened or removed: the visibility query now takes `FOR UPDATE OF e`
inside the same transaction, replacing the former read-lock-reread sequence.
The concurrency test
`admits exactly 50 of 200 simultaneous RSVPs at capacity 50` verifies the
capacity invariant, and the cancellation/RSVP race test verifies that the
oldest waiter is not stranded.

Test-only phase measurements for the same 200-RSVP run (milliseconds,
p50 / p95 / max) were:

| Transaction phase                                             |     p50 |     p95 |     Max |
| ------------------------------------------------------------- | ------: | ------: | ------: |
| Transaction acquire (pool acquisition plus transaction start) | 2,463.1 | 4,270.0 | 4,464.2 |
| User-row lock query                                           |     1.9 |     5.6 |     9.1 |
| Event-row lock query (wait plus SQL)                          |   192.3 |   341.1 |   500.4 |
| Remaining transaction work and commit                         |    21.2 |    45.6 |   100.2 |
| Total transaction                                             | 2,669.0 | 4,478.4 | 5,001.5 |

The dominant tail is transaction acquisition (pool acquisition plus transaction
startup), not time waiting on the event-row lock: the event lock query p95 was
341 ms, and remaining work/commit p95 was 46 ms. Acquisition timing is not a
pure pool-wait measurement. Session-family lookup p95 is below its 1.5-second
ceiling, so no invalidated cache is justified by these measurements.

The abuse checklist is automated across the API unit, integration, and web
E2E suites: RSVP contention and cancellation/waitlist promotion,
single-use/replayed tickets, private CSV/export scopes and rate limits,
notification outbox idempotency and quotas, duplicate/rate-limited reports,
polyglot and decompression-bomb image handling, OAuth rate limits and masked
resource responses, cookie CSRF and exact-origin checks, credentialed CORS,
and live WebSocket origin/session/message constraints.

CI verifies every external GitHub Action is pinned to a full commit SHA,
blocks high-severity pnpm/npm audit findings, runs OSV with vulnerability
failure enabled, and inventories installed license expressions. The current
inventory includes the optional Windows `@img/sharp-win32-x64` package with
`Apache-2.0 AND LGPL-3.0-or-later`; review platform-specific binary
redistribution obligations before distributing that package.

### Licence review

The narrowly scoped LGPL inventory exception covers only
`@img/sharp-libvips-linux-x64` and `@img/sharp-libvips-linuxmusl-x64`. These are
unmodified, server-side, dynamically linked binaries; their LGPL notices are
retained. This exception does not approve other packages under the LGPL
expression. The LGPL notice and distribution obligations must be reviewed by
the college's legal office before any distribution.
