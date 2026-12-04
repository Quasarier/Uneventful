# Security Review Findings

Review scope: independent repository review of the Uneventful application and
security documentation. The follow-up selected by the user remediated the one
confirmed vulnerability with a focused configuration/runtime change and tests.
No new dependency was added.

## SEC-001 — Production permits unencrypted database and Redis connections

- **Severity:** Medium
- **Confidence:** 8/10
- **Status:** Remediated in the working tree; deployment configuration has not
  been verified.
- **Affected files and lines:**
  - Original behavior: `apps/api/src/config/environment.ts:54-67,286-360`;
    `apps/api/src/config/environment.spec.ts:42-48,379`
  - Remediation: `apps/api/src/config/environment.ts:292-303`;
    `apps/api/src/config/environment.spec.ts:390-405`;
    `apps/api/src/database/prisma.service.ts:7-20`;
    `apps/api/src/rsvps/redis-connection.ts:1-12`
  - Conflicting documented requirement: `docs/security-baseline.md:224`
  - Data-inventory deployment caveat: `docs/data-inventory.md:72-77`
- **Evidence:** At review time, production configuration accepted `redis://`
  and PostgreSQL URLs without a verified TLS requirement. Redis TLS was
  conditional on `rediss://`, and PostgreSQL did not receive explicit TLS
  options. The original fixture and acceptance test demonstrated acceptance.
  The working-tree fix now requires PostgreSQL `sslmode=verify-full` and
  Redis `rediss://`, and explicitly configures certificate verification for
  both clients.
- **Reproduction:** In an isolated test environment, use the production
  plaintext values from the original production fixture and run the
  configuration validation. Before remediation it was accepted; after
  remediation, `environment.spec.ts` asserts these configurations are
  rejected. Do not use production credentials or connect to a real service
  to reproduce.
- **Impact:** If the application-to-database or application-to-Redis network
  path is observable or modifiable by an attacker, service credentials and
  application data may be exposed or traffic may be tampered with. The review
  did not establish that any current deployment actually uses plaintext
  transport; the confirmed defect is that production configuration does not
  prevent it.
- **Recommended fix:** Require `rediss://` with certificate verification for
  Redis in production. Require verified TLS for PostgreSQL (for example,
  certificate-validated SSL options), and add configuration tests that reject
  plaintext and unverified connections. Keep local/test exceptions explicitly
  scoped to non-production environments.
- **Verification after fix:** `corepack pnpm --filter @uneventful/api exec
vitest run src/config/environment.spec.ts src/database/prisma.service.spec.ts
src/rsvps/rsvps.module.spec.ts` passed (3 files / 63 tests). The full API unit
  suite passed (45 files / 259 tests); API typecheck and lint of changed API
  files passed. These checks do not prove a live deployment's CA trust chain
  or network configuration.

## Documentation and coverage discrepancies

These are evidence-backed documentation or assurance gaps, not additional
confirmed exploitable vulnerabilities:

| Item                                           | Evidence                                                                                       | Audit note                                                                                                                                      |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency versions in the baseline are stale  | `docs/security-baseline.md:12-13` versus `package.json:23-25`                                  | Baseline lists older glob/minimatch versions than the package manifest/lockfile. Refresh the inventory when next maintaining the baseline.      |
| OpenAPI scan does not cover all runtime routes | `docs/security-baseline.md:307`                                                                | Baseline records 57 OpenAPI paths versus 82 runtime method/path entries. ZAP coverage is therefore incomplete even when the scan itself passes. |
| Phase 1 STRIDE model absent                    | Search for `STRIDE`, `Phase 1`, `phase-1`, and `threat model` returned no matching model       | Threat-to-control traceability cannot be verified without the referenced model.                                                                 |
| Runbooks do not prove deployed controls        | `docs/runbooks/database-restore.md:3-16`; `account-takeover.md:8-14`; `leaked-secret.md:12-14` | Procedures align with inspected code at a procedural level, but no production operations or provider configuration were exercised.              |

## Threat traceability

No Phase 1 STRIDE model was located. The repository search covered the terms
`STRIDE`, `Phase 1`, `phase-1`, and `threat model`; no matching threat-model
artifact was found. Consequently, it is not possible to list each threat from
that model or claim a one-to-one mitigation/test mapping without inventing
threats. The implementation and tests reviewed for authentication, access
control, sessions, uploads, RSVP concurrency, tickets, privacy, and logging
are catalogued in [`asvs-l2-checklist.md`](./asvs-l2-checklist.md); that
catalogue is not a substitute for missing STRIDE traceability.

## Manual probing performed

No throwaway scripts were run against a live local application in this review.
The local integration runner stopped before starting services because Docker
was unavailable in WSL, and Playwright's test-list command lacked
`DATABASE_URL` and `REDIS_URL`. Therefore IDOR, race, header/cookie, replay,
and per-IP rate-limit probing against a running instance are **not verified**.
