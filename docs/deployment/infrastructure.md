# Infrastructure and deployment hardening

## Container runtime

`apps/api/Dockerfile` and `apps/web/Dockerfile` use the same immutable Node 22
image-index digest, multi-stage builds, and non-root `node` runtime users. The
build context excludes local environment files. The final images contain no
credentials. Both images have readiness-based Docker health checks.

Run the production-like local topology with generated disposable values:

```bash
bash scripts/smoke-compose-prod-like.sh
```

`compose.prod-like.yml` keeps PostgreSQL and Redis on a private Compose network
without host port mappings, requires Redis authentication, uses separate
application and migration roles, applies bounded CPU/memory, restarts long-lived
services, drops application capabilities by relying on the non-root images,
and enables read-only root filesystems with explicit temporary filesystems.
Only the local web and API loopback ports are published for smoke testing.
PostgreSQL’s server process and Redis/API/web processes run non-root. The
one-shot migration process runs as the non-root `node` user and is the only
container given the migration URL.

The smoke check starts with pulled database/Redis images and no-cache API,
migration and web image builds. It checks read-only roots, process UIDs,
unpublished database/Redis ports, API readiness, migration metadata
privileges, and an encrypted backup/restore into a fresh database.

## Trust proxy and client IP topology

Set `TRUST_PROXY_HOPS` explicitly in production. Express trusts exactly the
configured number of hops between the client and the API; do not use a broad
`true`/CIDR trust setting.

| Deployment path to the API                             | Value |
| ------------------------------------------------------ | ----: |
| Direct client-to-API (no proxy)                        |   `0` |
| One reverse proxy or load balancer                     |   `1` |
| Cloudflare directly to the API origin                  |   `1` |
| Cloudflare to a reverse proxy/load balancer to the API |   `2` |

Only count proxies that overwrite or append forwarding headers according to
the platform’s documented behavior. Lock the origin to those proxy networks.
If the origin can be reached directly, an attacker can spoof forwarding headers
that a trusted-hop configuration would otherwise accept. The API integration
test runs with zero trusted hops and proves that changing `X-Forwarded-For`
cannot change `req.ip` or evade the per-IP limiter. Deployment smoke checks do
not replace an origin-firewall verification.

## Managed data-store TLS

Production PostgreSQL and Redis endpoints must verify their server
certificates. Obtain the provider CA bundles from its authenticated control
plane or official endpoint and verify the published fingerprints out of band.
Mount the PostgreSQL bundle read-only at
`/run/uneventful-tls/postgres-ca.pem` and set
`DATABASE_TLS_CA_CERT_PATH` to that path. `DATABASE_URL` and
`MIGRATION_DATABASE_URL` must both specify `sslmode=verify-full` and
`sslrootcert=/run/uneventful-tls/postgres-ca.pem`; use the provider DNS name
covered by the certificate. Migration and backup/restore jobs need the same
read-only mount. The application and migration clients reject missing or
invalid CA bundles.

Mount the managed Redis CA bundle read-only at
`/run/uneventful-tls/redis-ca.pem`, set `REDIS_TLS_CA_CERT_PATH` to that path,
and use the provider's `rediss://` endpoint. Do not use a TLS bypass or turn
off certificate verification.

Rotate either CA with an overlap: distribute a bundle containing old and new
CA certificates to every dependent workload, verify connections, rotate the
provider endpoint certificate, then remove the old CA only after the provider
confirms it is no longer served. Keep the previous bundle available for
rollback. The local Compose smoke instead creates an ephemeral CA and server
certificates in a temporary directory, never commits them, and checks both
data stores over TLS.

## Connection capacity and timeouts

The API validates PostgreSQL pool size and idle/connect timeouts, plus the
Redis client timeout/retry settings. Defaults are 10 PostgreSQL connections
per API process, 10 seconds idle timeout, and 15 seconds to acquire a pool
connection. This leaves headroom below the RSVP transaction's 30-second
acquisition limit while avoiding premature errors during short bursts. Redis has
one connection per instantiated Redis client; `REDIS_MAX_CLIENTS` is the
server-side `maxclients` ceiling (256 by default), not a client-side pool.
Monitor actual client counts before increasing it.

Use the following capacity constraints and leave at least 20% for administration,
failover, migration, and monitoring:

```text
PostgreSQL:
  app replicas * DATABASE_POOL_MAX
  + worker replicas * worker pool size
  + migration/monitoring connections
  <= PostgreSQL max_connections * 0.8

Redis:
  app replicas * 4 API Redis clients
  + worker replicas * (queue clients + blocking subscribers)
  + monitoring/maintenance clients
  <= Redis maxclients * 0.8
```

The current API owns one rate-limit client and three Socket.IO/session clients
per process. Validate that count against the deployed client implementation
when adding a Redis-backed module. For a database capped at 200 connections,
10 API replicas with pool size 10 consume at most 100 application connections;
reserve the remaining capacity for workers, migration, operations, and failover.
Do not increase pool limits to address latency without measuring lock waits and
query time.

The local 200-RSVP k6 scenario is part of `RUN_E2E=1
bash scripts/test-integration-local.sh`. It emits transaction/lock timing and
reports p95. Record the observed p95 and lock/query breakdown with each
capacity-related change; a passing run is not evidence of production capacity.

## S3 deployment templates

The JSON files in `infra/aws/` are request bodies/templates for AWS S3
configuration and IAM. Replace `${BUCKET_NAME}` and `${KMS_KEY_ARN}` in a
controlled infrastructure pipeline. Restrict CORS to the real HTTPS campus
origin before application. Apply bucket public access blocking, KMS server-side
encryption, TLS-only policy, 1-day staging upload expiration and incomplete
multipart cleanup. The API role permits only object get/put/delete under the
two exact event-image prefixes and cannot list or administer the bucket.

Run the structural regression checks with:

```bash
node scripts/validate-s3-templates.mjs
```

An organization may need additional KMS key-policy grants for the API role;
review those separately and keep the key policy scoped to this bucket. Do not
make the bucket public to simplify image delivery.

## CI image gates

The `infrastructure` workflow job lints both Dockerfiles with a pinned
Hadolint image, validates the S3 templates, runs the Compose smoke/restore test,
then scans API, migration, and web images using pinned Trivy. High and Critical
image vulnerabilities block CI. No image vulnerability exceptions are
currently accepted. A future exception must name the image/package/CVE, reason,
mitigation, owner, and review date in `docs/security-baseline.md`.

## Environment separation

Use distinct cloud accounts/projects or equivalent security boundaries for
staging and production. Keep databases, Redis, buckets, KMS keys, OAuth
clients, email provider credentials, signing keys, backup encryption keys,
DNS, and alert destinations independent. Production data must never be copied
into staging; use synthetic or explicitly anonymized fixtures. Require
protected environments and independent approval for production changes.

## Backup, recovery, and privacy

Use `scripts/backup-postgres.sh backup <file>` and
`scripts/backup-postgres.sh restore <file>` with a 32-byte
`BACKUP_ENCRYPTION_KEY_B64` held by the secret manager. The script encrypts
plain `pg_dump` output with AES-256-GCM and authenticates it before restore.
The deployment environment must provide current `pg_dump` and `psql` clients.
The CI/local Compose smoke uses the same crypto format and restores a seeded
database to a fresh database, compares user/event/RSVP counts, and runs the
database constraint verification as the application role.

Target objectives:

- **RPO:** 15 minutes using continuous WAL archiving plus daily encrypted base
  backups; alert if the latest successful WAL archive exceeds this window.
- **RTO:** 4 hours for a single-region database restore, application rollout,
  integrity checks, and controlled traffic re-opening.
- **Retention:** 35 daily base-backup days and 35 days of encrypted WAL/object
  retention, unless the institution’s approved retention schedule is stricter.
  Keep an immutable copy in a separately permissioned account.

Backups are encrypted snapshots and can contain users whose accounts were
deleted after that snapshot. See [the data inventory and retention policy](../data-inventory.md).
Deleting live records does not rewrite immutable backups. Let backup artifacts
expire on the documented schedule, restrict restore access, and after every
restore replay deletion/anonymization tombstones recorded since the snapshot
before enabling user traffic. `scripts/backup-postgres.sh restore` requires
`RESTORE_DELETION_TOMBSTONES_FILE`, performs a dry run and applies replay before
reporting success. The tombstone file must come from an independently retained,
restricted deletion ledger; a database snapshot cannot supply deletions made
after it was created. Keep restore databases private and destroy them after
verification.

## Deployment workflow template

[`deploy-template.yml`](./deploy-template.yml) is documentation, not an active
GitHub Actions workflow: it is deliberately outside `.github/workflows/` and
cannot be dispatched by GitHub as stored. If operators later copy it into
`.github/workflows/`, keep it manual-only (`workflow_dispatch`), retain the
separate boolean confirmation and `ENABLE_PRODUCTION_DEPLOY=true` gate, and
configure the GitHub `production` environment with required human reviewers
before enabling the repository variable. The template builds/pushes immutable
commit-tagged images, runs production-like smoke checks, then uses a
pinned-host SSH connection to update the protected Compose deployment
directory. The remote script saves the previous image references, waits for
API/web health, and restores the previous references and containers if health
fails. No production environment approval settings can be enforced by this
documentation file.

Keep the workflow disabled by leaving the repository variable unset and the
production environment unconfigured. Before enabling it, establish SSH
known-host fingerprints out-of-band, configure the remote’s protected `.env`
and registry pull credentials, and require environment reviewers. Never print
secret values. Database migrations must use expand/contract changes compatible
with both current and immediately previous application images; restoring old
images cannot undo an incompatible schema migration.
