# Independent Security Review Summary

## Executive summary

**Recommendation: NO-GO for a limited pilot with real students at this time.**
The audit found that production configuration accepted plaintext PostgreSQL
and Redis connections. A user-selected follow-up has now enforced verified
TLS in the working tree and added regression tests. Deployment-side CA trust,
network settings, database-backed integration/E2E tests, and several security
scanners remain unverified because Docker or required local configuration was
unavailable.

This is a repository-level security review, not an ASVS certification or a
production penetration test. The follow-up changed API TLS configuration,
added focused tests, and clarified deployment requirements; it added no
dependencies.

## Findings

| ID      | Severity | Summary                                                                                                                                                                                                         |
| ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SEC-001 | Medium   | Production does not require verified TLS for PostgreSQL and Redis connections. Details and reproduction: [`findings.md`](./findings.md#sec-001--production-permits-unencrypted-database-and-redis-connections). |

No other high-confidence exploitable vulnerability was confirmed. This is not
evidence that untested or deployment-dependent controls are secure.

## Requirements, tests, and results

| Requirement / check                                              | Test or command                                                                                                                                                                                                                                                                          | Result                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| API unit tests, including TLS regression tests                   | `corepack pnpm --filter @uneventful/api test`                                                                                                                                                                                                                                            | **Passed:** 45 files, 259 tests.                                                                                               |
| Targeted TLS regression tests                                    | `corepack pnpm --filter @uneventful/api exec vitest run src/config/environment.spec.ts src/database/prisma.service.spec.ts src/rsvps/rsvps.module.spec.ts`                                                                                                                               | **Passed:** 3 files, 63 tests.                                                                                                 |
| API TypeScript checks                                            | `corepack pnpm --filter @uneventful/api typecheck`                                                                                                                                                                                                                                       | **Passed.**                                                                                                                    |
| Changed API file lint                                            | `corepack pnpm --filter @uneventful/api exec eslint src/config/environment.ts src/config/environment.spec.ts src/database/prisma.service.ts src/database/prisma.service.spec.ts src/rsvps/rsvps.module.ts src/rsvps/redis-connection.ts src/rsvps/rsvps.module.spec.ts --max-warnings=0` | **Passed.**                                                                                                                    |
| Web unit tests                                                   | `corepack pnpm --filter @uneventful/web test`                                                                                                                                                                                                                                            | **Passed:** 3 files, 13 tests.                                                                                                 |
| Static analysis                                                  | Semgrep OWASP Top 10 and TypeScript rules                                                                                                                                                                                                                                                | **Passed:** 311 tracked files scanned, 0 findings. Exact invocation was not retained in the audit notes.                       |
| Dependency audit                                                 | `corepack pnpm audit --audit-level high`                                                                                                                                                                                                                                                 | **Passed:** no known vulnerabilities.                                                                                          |
| Web dependency audit                                             | `npm audit --no-package-lock --audit-level=high --prefix apps/web`                                                                                                                                                                                                                       | **Passed:** 0 vulnerabilities.                                                                                                 |
| API dependency audit                                             | `npm audit --no-package-lock --audit-level=high --prefix apps/api`                                                                                                                                                                                                                       | **Passed:** 0 vulnerabilities.                                                                                                 |
| Workflow action pins                                             | `node scripts/check-pinned-actions.mjs`                                                                                                                                                                                                                                                  | **Passed:** Actions use full-SHA pins.                                                                                         |
| Workflow file references                                         | `node scripts/check-workflow-references.mjs`                                                                                                                                                                                                                                             | **Passed:** 14 references checked.                                                                                             |
| License inventory tests                                          | `node --test scripts/check-license-inventory.test.mjs`                                                                                                                                                                                                                                   | **Passed:** 5/5.                                                                                                               |
| Runtime route inventory and authorization matrix                 | `corepack pnpm --filter @uneventful/api routes`; permission-matrix test in API suite                                                                                                                                                                                                     | Route listing completed; permission-matrix unit test passed.                                                                   |
| Local integration runner                                         | `RUN_E2E=1 bash scripts/test-integration-local.sh`                                                                                                                                                                                                                                       | **Not completed:** Docker was unavailable inside WSL; runner stopped before starting disposable services or integration tests. |
| Playwright                                                       | `corepack pnpm --filter @uneventful/web exec playwright test --list`                                                                                                                                                                                                                     | **Not completed:** required `DATABASE_URL` and `REDIS_URL` were unset; no browser tests ran.                                   |
| Gitleaks full-history scan                                       | Gitleaks unavailable locally                                                                                                                                                                                                                                                             | **Not run.**                                                                                                                   |
| OSV scan                                                         | OSV Scanner unavailable locally                                                                                                                                                                                                                                                          | **Not run.**                                                                                                                   |
| Trivy image scans                                                | Trivy unavailable locally                                                                                                                                                                                                                                                                | **Not run.**                                                                                                                   |
| ZAP baseline and API scans                                       | Docker unavailable to the local runner                                                                                                                                                                                                                                                   | **Not run.**                                                                                                                   |
| Live OAuth, local attack probes, and database-backed integration | No running disposable application/services                                                                                                                                                                                                                                               | **Not run.**                                                                                                                   |

The API and web unit-test counts above are actual results from this review.
Integration-test references in the checklist identify tests present in the
repository; they were not run unless explicitly stated.

## STRIDE traceability

No Phase 1 / STRIDE threat-model document was found after searching the
repository for `STRIDE`, `Phase 1`, `phase-1`, and `threat model`. Therefore,
the review cannot enumerate the model's threats or map every threat to a
mitigation and test. Create or restore the threat model and link each threat to
an implementation control and executable test before treating threat
traceability as complete.

## Residual risks and pilot conditions

The following conditions should be met before reconsidering a pilot:

1. Verify the production PostgreSQL certificate chain and Redis TLS endpoint
   against the actual deployment environment; the repository now enforces
   `sslmode=verify-full`, certificate verification, and `rediss://`.
2. Run the integration and Playwright suites with fresh disposable services,
   including authorization, concurrency, privacy, and socket tests.
3. Run Gitleaks over full history, OSV, Trivy against the actual deployment
   images, and ZAP baseline/API scans; preserve reports and remediate or
   formally accept findings.
4. Verify deployment-side object-storage encryption, backup encryption,
   retention, restoration, and deletion/tombstone reconciliation.
5. Restore the Phase 1 STRIDE model or document its replacement, then trace
   each threat to code and tests.
6. Reconcile OpenAPI inventory with runtime routes; the baseline records 57
   OpenAPI paths compared with 82 runtime method/path entries.
7. Refresh stale dependency-version statements in `docs/security-baseline.md`.

The data inventory correctly states that cloud/provider encryption and backup
controls cannot be verified from repository code. Human review of provider
configuration and operational readiness is required.

## Not verified

- Production deployment configuration, live database/Redis TLS, cloud storage
  policy, backup encryption, retention, restore, and deletion reconciliation.
- Local application attack probes for IDOR, concurrency, cookie/header
  behavior, token replay, and per-IP rate-limit bypass.
- Database-backed integration tests and Playwright.
- Full-history Gitleaks, OSV Scanner, Trivy image scans, and ZAP baseline/API
  scans.
- Live Google OAuth behavior and third-party/provider-side configuration.
- Exhaustive compliance with every ASVS Level 2 requirement; the checklist is
  limited to repository-relevant controls and available evidence.
