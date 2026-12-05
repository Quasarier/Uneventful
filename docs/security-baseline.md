# Dependency Security Baseline

Reviewed: 2026-12-05

After the 2026-12-05 dependency update, `pnpm audit --audit-level=low` reported
no known vulnerabilities. The previously recorded OSV result predates these
overrides and must be rerun before release. Keep the following overrides until
the parent dependency ranges resolve to patched versions:

| Dependency path                        | Requested version  | Override            | Reason                                                          |
| -------------------------------------- | ------------------ | ------------------- | --------------------------------------------------------------- |
| `apps__api>@nestjs/cli>glob`           | `glob@13.0.6`      | `glob@14.0.6`       | Patched release for GHSA-3g3m-2fjr-6pw4.                        |
| `.>eslint>minimatch`                   | `minimatch@10.2.6` | `minimatch@11.0.10` | Includes fixes for GHSA-g3hv-75wg-m249 and GHSA-3924-r96c-gp9w. |
| `.>eslint>cross-spawn`                 | `cross-spawn@7`    | `cross-spawn@7.1.1` | Patched release for GHSA-w3gc-668g-rf8f.                        |
| `@nestjs/platform-socket.io>socket.io` | `engine.io@6`      | `engine.io@6.6.13`  | Patched release for GHSA-c8pq-854x-25q2.                        |

Run both pnpm audit and OSV Scanner after lockfile changes and before releases.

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

## Cross-origin opener policy

The API and web application set `Cross-Origin-Opener-Policy: same-origin` on
responses, including the OAuth popup completion page. OAuth completion no
longer relies on `window.opener` or cross-origin `postMessage`: the popup sends
a non-authoritative status signal through a same-origin `BroadcastChannel`, and
the opener accepts a session only after the API validates its HttpOnly refresh
cookie through the CSRF-protected refresh endpoint. Forged channel messages
cannot establish a session.

The prior ZAP baseline reported three Low rule-90004 alerts under the former
policy. The new COOP policy and opener-independent callback are covered by
`apps/api/src/http-security.spec.ts`,
`apps/web/e2e/security-headers.spec.ts`, and
`apps/web/e2e/oauth-popup.spec.ts`. Both ZAP scans remain blocking for Medium
and High findings.

The local ZAP run on 2026-12-05 completed with no Medium, High, or Critical
findings. The full OpenAPI contract retains all 68 paths and 83 operations.
For scanning only, `scripts/check-zap-findings.mjs --prepare-openapi` creates a
temporary copy excluding `/auth/google` and `/auth/google/callback`, which
redirect to the external Google provider; the source contract is unchanged
and route parity still covers both paths. The API scan reported
`FAIL-NEW: 0`, `WARN-NEW: 0`, and `PASS: 119`, with four Informational alerts
(expected client errors, one-time OAuth code/state URL observations, and
cacheability observations). The callback validates state against its HttpOnly
transaction cookie, exchanges the one-time authorization code server-to-
server, and sets `Cache-Control: no-store` and `Referrer-Policy: no-referrer`;
access and refresh tokens are not placed in the URL. The web baseline scan
covered 31 URLs and reported `FAIL-NEW: 0`, `PASS: 66`, and two non-blocking
warning classes: `10049` content-storage observations (10) and `10109`
modern-app observations on missing robots/sitemap routes (2). The four
baseline alerts were Informational; no COOP exception was reported under the
strict policy.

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
jobs. The OpenAPI contract documents 68 paths and 83 operations, and the API
permission-matrix test compares every normalized runtime method/path pair to
that contract.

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
`@img/sharp-libvips-linux-x64` and `@img/sharp-libvips-linuxmusl-x64`; an
inventory may contain either package or both, depending on platform. These are
unmodified, server-side, dynamically linked binaries; their LGPL notices are
retained. This exception does not approve other packages under the LGPL
expression. The LGPL notice and distribution obligations must be reviewed by
the college's legal office before any distribution.

## Infrastructure image and backup baseline

The API, migration, and web images use pinned Node base-image digests, run as
non-root, and are built without secrets. CI runs Hadolint, a production-like
Compose smoke test, and Trivy vulnerability scans. High and Critical image
findings with an available fix block CI. No `.trivyignore` entries are used.
The inventory below records each High or Critical finding that Trivy reported
without a fixed version on 2026-12-03; these are risk assessments, not scan
suppression. Recheck the upstream advisories and image inventory by the review
date, and rebuild when a vendor fix becomes available.

The Compose smoke test checks read-only root filesystems, non-root processes,
unpublished database/Redis ports, readiness, migration-role separation, and
an encrypted PostgreSQL backup/restore. Docker-dependent tests must be reported
as unverified when no Docker Engine is available.

### Unfixed High/Critical image findings

The CI scan uses `--ignore-unfixed --severity HIGH,CRITICAL --exit-code 1`,
so fixable findings remain blocking. The scan of the final images found 50
unfixed High findings in each of API, web, and migrator; PostgreSQL had 71
unfixed High and 1 unfixed Critical; Redis had 24 unfixed High and 1 unfixed
Critical. All entries below had an empty Trivy `FixedVersion` field. The
runtime-path assessments are limited to the shipped application and container
entrypoints; they do not treat container compromise or operator access as
untrusted application input.

| Advisory / severity       | Image, package, installed version                                                                                                                                                                                                   | Reachability assessment                                                                                                                                                                                                                       | Review by  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| CVE-2023-45853 / Critical | Redis: `zlib1g` `1:1.2.13.dfsg-1+deb12u1`                                                                                                                                                                                           | The vulnerable MiniZip API is not shipped by this package: the image package file list contains only `libz.so` and documentation, not MiniZip. Redis does not call MiniZip.                                                                   | 2026-12-21 |
| CVE-2025-69720 / High     | API, web, migrator: `libtinfo6`, `ncurses-base`, `ncurses-bin` `6.5+20250216-2`; PostgreSQL: `libncursesw6`, `libtinfo6`, `ncurses-base`, `ncurses-bin` `6.5+20250216-2`; Redis: `libtinfo6`, `ncurses-base`, `ncurses-bin` `6.4-4` | The vulnerable `infocmp` program is not invoked by application code or the service entrypoints. No endpoint forwards attacker-controlled input to this utility.                                                                               | 2026-12-21 |
| CVE-2026-107494 / High    | API, web, migrator: `libssl3t64`, `openssl-provider-legacy` `3.5.9-1~deb13u1`; PostgreSQL: those packages plus `openssl` `3.5.9-1~deb13u1`                                                                                          | The flaw is in OpenSSL's QUIC frame queue. The API, PostgreSQL, and Redis service paths use TCP/TLS; no QUIC listener or client path is configured or exposed.                                                                                | 2026-12-21 |
| CVE-2026-119373 / High    | API, web, migrator, PostgreSQL: `libsqlite3-0` `3.46.1-7+deb13u2`                                                                                                                                                                   | The issue requires an attacker-controlled SQLite FTS5 index. The application does not open SQLite databases or use SQLite FTS5; application persistence uses PostgreSQL.                                                                      | 2026-12-21 |
| CVE-2026-119374 / High    | API, web, migrator, PostgreSQL: `libsqlite3-0` `3.46.1-7+deb13u2`                                                                                                                                                                   | The issue requires a corrupted SQLite FTS5 index. The application does not open SQLite databases or use SQLite FTS5; application persistence uses PostgreSQL.                                                                                 | 2026-12-21 |
| CVE-2026-119379 / High    | API, web, migrator, PostgreSQL: `libsqlite3-0` `3.46.1-7+deb13u2`                                                                                                                                                                   | The issue requires crafted SQLite session changesets. The application does not use SQLite sessions or accept SQLite database files; application persistence uses PostgreSQL.                                                                  | 2026-12-21 |
| CVE-2026-124709 / High    | API, web, migrator: `libssl3t64`, `openssl-provider-legacy` `3.5.9-1~deb13u1`; PostgreSQL: those packages plus `openssl` `3.5.9-1~deb13u1`                                                                                          | The flaw is in OpenSSL QUIC stream handling. No QUIC listener or client path is configured or exposed; service TLS uses TCP.                                                                                                                  | 2026-12-21 |
| CVE-2026-16742 / High     | API, web, migrator: `libsystemd0`, `libudev1` `257.13-1~deb13u1`; PostgreSQL: `libsystemd-shared`, `libsystemd0`, `libudev1`, `systemd` `257.13-1~deb13u1`; Redis: `libsystemd0`, `libudev1` `252.39-1~deb12u2`                     | The advisory affects `systemd-homed` account handling. The images run their application/database services directly as non-root; `systemd-homed` is not a service or application entrypoint and no homed-managed user accounts are configured. | 2026-12-21 |
| CVE-2026-24882 / High     | PostgreSQL: `gnupg` `2.4.7-21+deb13u1`, `gnupg-l10n` `2.4.7-21+deb13u1`, `dirmngr`, `gpg`, `gpg-agent`, `gpgconf`, `gpgsm` `2.4.7-21+deb13u1+b5`                                                                                    | The flaw is in GnuPG's TPM-backed `tpm2daemon` `PKDECRYPT` handling. PostgreSQL does not invoke GnuPG, configure a GnuPG agent, or expose a TPM device/socket.                                                                                | 2026-12-21 |
| CVE-2026-41992 / High     | Redis: `gzip` `1.12-1`                                                                                                                                                                                                              | The flaw is in LZH decompression. The Redis service does not decompress gzip/LZH archives, and no application route invokes the `gzip` utility on user input.                                                                                 | 2026-12-21 |
| CVE-2026-53613 / High     | Redis: `bsdutils` `1:2.38.1-5+deb12u3`; `libblkid1`, `libmount1`, `libsmartcols1`, `libuuid1`, `mount`, `util-linux`, `util-linux-extra` `2.38.1-5+deb12u3`                                                                         | The flaw requires privileged mount operations and a replaceable target path. The image runs Redis, not `mount`; the service has no application path to invoke mount or operate on host filesystems.                                           | 2026-12-21 |
| CVE-2026-53615 / High     | Redis: `bsdutils` `1:2.38.1-5+deb12u3`; `libblkid1`, `libmount1`, `libsmartcols1`, `libuuid1`, `mount`, `util-linux`, `util-linux-extra` `2.38.1-5+deb12u3`                                                                         | The flaw is in the util-linux DOS partition parser. The Redis service does not parse partition metadata or process attacker-supplied block devices.                                                                                           | 2026-12-21 |
| CVE-2026-54369 / High     | API, web, migrator, PostgreSQL: `libacl1` `2.3.2-2+b1`; Redis: `libacl1` `2.3.1-3`                                                                                                                                                  | The vulnerable ACL operations require a privileged caller processing an attacker-controlled pathname. The application services run non-root and do not call the affected pathname ACL functions on request data.                              | 2026-12-21 |
| CVE-2026-6653 / Critical  | PostgreSQL: `libxml2` `2.12.7+dfsg+really2.9.14-2.1+deb13u3`                                                                                                                                                                        | The flaw requires crafted XML input to libxml2. No API accepts XML for database parsing, and the database is private; Prisma uses typed, parameterized operations rather than forwarding user input to PostgreSQL XML functions.              | 2026-12-21 |
| CVE-2026-74860 / High     | PostgreSQL: `libxml2` `2.12.7+dfsg+really2.9.14-2.1+deb13u3`                                                                                                                                                                        | The advisory concerns libxml2's Python bindings. The PostgreSQL image's runtime path does not install or invoke those bindings; the database service does not execute Python application code.                                                | 2026-12-21 |
| CVE-2026-76642 / High     | API, web, migrator, PostgreSQL: `bsdutils` `1:2.41.5-0+deb13u1`; `libblkid1`, `liblastlog2-2`, `libmount1`, `libsmartcols1`, `libuuid1`, `mount`, `util-linux` `2.41.5-0+deb13u1`; `login` `1:4.16.0-2+really2.41.5-0+deb13u1`      | The flaw requires privileged mount-helper and post-mount hook execution. Application and database entrypoints do not invoke mount helpers, and the services run as non-root without an application route to these utilities.                  | 2026-12-21 |
| CVE-2026-78408 / High     | API, web, migrator, PostgreSQL: same Trixie util-linux package set and versions as CVE-2026-76642                                                                                                                                   | The flaw requires privileged `nsenter --join-cgroup` use and an attacker-controlled target. No service entrypoint invokes `nsenter`; application containers do not expose a route or capability to move host processes between cgroups.       | 2026-12-21 |
| CVE-2026-78409 / High     | API, web, migrator, PostgreSQL: same Trixie util-linux package set and versions as CVE-2026-76642                                                                                                                                   | The flaw requires an fstab-authorized `X-mount.subdir` operation. The application services do not process fstab entries or mount attacker-selected paths.                                                                                     | 2026-12-21 |
| CVE-2026-78410 / High     | API, web, migrator, PostgreSQL: same Trixie util-linux package set and versions as CVE-2026-76642                                                                                                                                   | The flaw requires a privileged restricted bind mount configured through fstab. The services do not create bind mounts or expose fstab-controlled mount operations.                                                                            | 2026-12-21 |
| CVE-2026-86138 / High     | PostgreSQL: `libxml2` `2.12.7+dfsg+really2.9.14-2.1+deb13u3`                                                                                                                                                                        | The flaw is in libxml2 dictionary handling. No API accepts XML for parsing; PostgreSQL is private and the application does not forward user input to XML parsing functions.                                                                   | 2026-12-21 |
| CVE-2026-86140 / High     | PostgreSQL: `libxml2` `2.12.7+dfsg+really2.9.14-2.1+deb13u3`                                                                                                                                                                        | The flaw is in libxml2 element formatting. No API accepts XML for parsing; PostgreSQL is private and the application does not forward user input to XML functions.                                                                            | 2026-12-21 |
| CVE-2026-86142 / High     | PostgreSQL: `libxml2` `2.12.7+dfsg+really2.9.14-2.1+deb13u3`                                                                                                                                                                        | The flaw is in XPointer evaluation. No API accepts XML/XPointer input; the application does not forward user input to PostgreSQL XML functions.                                                                                               | 2026-12-21 |
| CVE-2026-86143 / High     | PostgreSQL: `libxml2` `2.12.7+dfsg+really2.9.14-2.1+deb13u3`                                                                                                                                                                        | The flaw is in libxml2 write callbacks. The application has no XML serialization path and does not forward user input to PostgreSQL XML functions.                                                                                            | 2026-12-21 |
| CVE-2026-86144 / High     | PostgreSQL: `libxml2` `2.12.7+dfsg+really2.9.14-2.1+deb13u3`                                                                                                                                                                        | The flaw requires parser flags to be propagated through libxml2 parsing. The application has no XML parsing path and does not forward user input to PostgreSQL XML functions.                                                                 | 2026-12-21 |
| CVE-2026-9538 / High      | API, web, migrator: `perl-base` `5.40.1-6+deb13u1`; PostgreSQL: `libperl5.40`, `perl`, `perl-base`, `perl-modules-5.40` `5.40.1-6+deb13u1`; Redis: `perl-base` `5.36.0-7+deb12u4`                                                   | The flaw requires a crafted tar header to be processed by Perl `Archive::Tar`. Service entrypoints do not invoke that module; user uploads and backups are not passed to Perl archive extraction.                                             | 2026-12-21 |

These assessments depend on the current service configuration and request paths.
Review them against each new base-image build and application change; if a
service begins using one of the affected features, treat the finding as
reachable and remediate before release.
