# Security Review Findings

Review scope: independent repository review of the Uneventful application and
security documentation. Following the user's selection to fix all findings,
this follow-up made minimal source, test, contract, and dependency updates, and
reran local checks. No commit was created.

## SEC-001 — Production permits unencrypted database and Redis connections

- **Severity:** Medium
- **Confidence:** 8/10
- **Status:** Resolved in the current code. Production requires verified
  PostgreSQL and Redis TLS; deployment trust chains and managed-service
  settings remain unverified.
- **Affected files and lines:**
  - Original behavior: `apps/api/src/config/environment.ts:54-67,286-360`;
    `apps/api/src/config/environment.spec.ts:42-48,379`
  - Remediation: `apps/api/src/config/environment.ts:292-303`;
    `apps/api/src/config/environment.spec.ts:390-405`;
    `apps/api/src/database/prisma.service.ts:7-20`;
    `apps/api/src/rsvps/redis-connection.ts:1-12`
  - Baseline TLS requirement: `docs/security-baseline.md:224`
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
- **Verification after fix:** Previously recorded focused TLS tests passed
  (3 files / 63 tests), as did the API unit suite (45 files / 259 tests),
  typecheck, and changed-file lint. They were not rerun in this follow-up.
  The current integration run used disposable local PostgreSQL and Redis
  services and passed 138/138 tests. None of these checks proves a live
  deployment's CA trust chain or network configuration.

## SEC-002 — Vulnerable `cross-spawn` version is forced by the root override

- **Severity:** High (upstream advisory); **Confidence:** 10/10
- **Status:** Resolved in the working tree; clean audit verified.
- **Affected files and lines:** `package.json:45`;
  `pnpm-lock.yaml` cross-spawn override and package snapshots.
- **Evidence:** The earlier audit found GHSA-w3gc-668g-rf8f. The vulnerable range is
  `>=7.0.0 <7.1.1`; the patched version is `>=7.1.1`. The locked path is
  `.>eslint>cross-spawn`; the root override now selects `7.1.1`.
- **Verification:** `corepack pnpm audit --audit-level=low` completed with
  `No known vulnerabilities found`. The dependency is development tooling,
  not an application runtime dependency.

## SEC-003 — API scan contract omits runtime operations

- **Severity:** Medium (assurance/coverage gap); **Confidence:** 10/10
- **Status:** Resolved in the working tree; the new parity test passes.
- **Affected files and lines:** `apps/api/openapi.yaml` (68 paths, 83
  operations); `apps/api/src/security/permission-matrix.spec.ts:102-135`.
- **Evidence:** The OpenAPI contract now documents all 83 runtime operations.
  The misplaced event-delete operation is under `/events/{id}`, and the
  contract includes the missing OAuth, health, metrics, cancellation, submit,
  image upload, confirmation, and image-read paths. A normalized runtime-to-
  OpenAPI method/path parity test fails if this drifts again.
- **Verification:** `Nest route permission matrix` passed with the API
  security-focused tests (2 files, 6 tests). The full local integration
  runner's OpenAPI-driven ZAP result is recorded below after completion.
- **Impact:** Security scanning and contract review can miss access-control,
  upload, session-revocation, and health/metrics behavior. Route-level
  integration and authorization tests partially mitigate but do not replace
  API scan coverage.
- **Residual limitation:** Route parity verifies method/path coverage, not
  complete request/response semantics for each operation. ZAP coverage still
  does not replace authorization and integration tests.

## SEC-004 — COOP exception weakens opener isolation on application pages

- **Severity:** Low (documented exception); **Confidence:** 9/10
- **Status:** Resolved in the working tree; Playwright verifies the OAuth flow.
- **Affected files and lines:** `apps/api/src/http-security.ts:19`;
  `apps/web/next.config.ts:31-32`; `apps/web/src/middleware.ts`;
  `apps/web/src/components/google-login.tsx`;
  `apps/web/src/app/auth/popup/page.tsx`.
- **Evidence:** API and web responses now use
  `Cross-Origin-Opener-Policy: same-origin`. OAuth completion no longer uses
  `window.opener` or `postMessage`: a same-origin `BroadcastChannel` provides
  only a completion signal, and a CSRF-protected refresh request validates the
  HttpOnly session cookie before the client accepts a session. The signal
  alone cannot authenticate a user.
- **Verification:** API header tests passed; the full Playwright run passed
  38/38, including tests for forged completion signals, provider cancellation,
  successful completion without `window.opener`, and strict security headers.

## SEC-005 — Engine.IO denial-of-service dependency advisory

- **Severity:** High (upstream advisory); **Confidence:** 10/10
- **Status:** Resolved in the working tree; clean audit verified.
- **Affected files and lines:** `package.json:46`; `pnpm-lock.yaml` Engine.IO
  package and Socket.IO dependency snapshots.
- **Evidence:** A follow-up audit after SEC-002 remediation found
  GHSA-c8pq-854x-25q2 in `engine.io@6.6.12`, used by the API Socket.IO
  transport. Upstream fixes this unbounded chunk-buffering denial-of-service
  issue in `6.6.13`.
- **Fix and verification:** The root override now pins `engine.io` to
  `6.6.13`; `corepack pnpm audit --audit-level=low` reports no known
  vulnerabilities.

## SEC-006 — Minimatch matcher-cache advisory

- **Severity:** Low (upstream advisory); **Confidence:** 9/10
- **Status:** Resolved in the working tree; clean audit verified.
- **Affected files and lines:** `package.json:42-43`; `pnpm-lock.yaml`
  minimatch package and CLI dependency snapshots.
- **Evidence:** A follow-up audit found GHSA-3924-r96c-gp9w in
  `minimatch@11.0.9`, used by the API Nest CLI dependency tree. Upstream fixes
  the matcher-cache poisoning behavior in `11.0.10`.
- **Fix and verification:** Both minimatch overrides now resolve to
  `11.0.10`; `corepack pnpm audit --audit-level=low` reports no known
  vulnerabilities.

## Documentation and coverage discrepancies

These are evidence-backed documentation or assurance gaps, not additional
confirmed exploitable vulnerabilities:

| Item                                    | Evidence                                                                                       | Audit note                                                                                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency audit baseline               | `package.json:42-46`; `docs/security-baseline.md:3-18`                                         | `pnpm audit --audit-level=low` is clean after updating cross-spawn, Engine.IO, and minimatch overrides; rerun OSV after the lockfile changes. |
| OpenAPI route coverage                  | `apps/api/openapi.yaml`; `apps/api/src/security/permission-matrix.spec.ts:102-135`             | 68 paths/83 operations match the 83 runtime method/path pairs; the new parity test guards this contract.                                      |
| Phase 1 STRIDE model absent             | Search for `STRIDE`, `Phase 1`, `phase-1`, and `threat model` returned no matching model       | Threat-to-control traceability cannot be verified without the referenced model.                                                               |
| Runbooks do not prove deployed controls | `docs/runbooks/database-restore.md:3-16`; `account-takeover.md:8-14`; `leaked-secret.md:12-14` | Procedures align with inspected code at a procedural level, but no production operations or provider configuration were exercised.            |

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

The local integration runner executed against disposable PostgreSQL and Redis
services. These HTTP/socket and browser tests provide the live probe evidence:

| Requirement                         | Test name                                                                                                                                                                 | Test file                                                                                    | Actual result                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Mask hidden resource IDs (IDOR)     | `returns the same 404 for hidden and unknown IDs across state-changing event routes`; `prevents one student from reading, cancelling, or changing another student RSVP`   | `apps/api/test/events.integration.ts`; `apps/api/test/rsvps.integration.ts`                  | Passed in the 138/138 API integration run.                                                  |
| RSVP race/capacity                  | `admits exactly 50 of 200 simultaneous RSVPs at capacity 50`                                                                                                              | `apps/api/test/rsvps.integration.ts`                                                         | Passed; exactly the configured capacity was admitted.                                       |
| Token replay                        | `rotates a refresh token and revokes its entire family on replay`                                                                                                         | `apps/api/test/auth.integration.ts`                                                          | Passed in the integration run.                                                              |
| Cookie Origin/CSRF                  | `requires exact Origin and CSRF headers for both cookie-backed auth routes`                                                                                               | `apps/api/test/auth.integration.ts`                                                          | Passed; hostile/incomplete headers were denied and valid flow succeeded.                    |
| Forwarded-IP spoof and per-IP limit | `does not trust client-supplied forwarding headers when identifying an anonymous IP`; `returns 429 with Retry-After when the anonymous IP limit is exceeded over HTTP`    | `apps/api/test/auth-rate-limit.integration.ts`                                               | Passed; spoofed XFF did not alter the loopback IP and subsequent requests received 429.     |
| WebSocket authorization             | `rejects a spoofed handshake origin and caps each user at three live sockets`; `disconnects sockets after admin role revocation, suspension, and club membership changes` | `apps/api/test/rsvps.integration.ts`                                                         | Passed in the integration run.                                                              |
| Browser security headers            | `sets security headers and a per-response nonce on main pages`                                                                                                            | `apps/web/e2e/security-headers.spec.ts`                                                      | Passed as part of Playwright 38/38; popup exception is separately documented.               |
| Private metrics endpoint            | Unauthenticated `GET /api/v1/metrics`                                                                                                                                     | `apps/api/src/observability/metrics.controller.spec.ts`; `scripts/test-integration-local.sh` | Passed: controller returns masked 404; local E2E smoke and ZAP API scan confirmed HTTP 404. |

These are executed integration/browser tests, not separately authored
black-box probe scripts. No production service or live Google OAuth provider
was contacted.

## Scanner and runtime results

| Check                                      | Result                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Semgrep 1.185.0, OWASP Top 10 + TypeScript | 316 tracked files, 112 rules, 0 findings; passed.                                                                                                                                                                                                                                           |
| API integration suite                      | 8 files, 138/138 passed.                                                                                                                                                                                                                                                                    |
| Playwright                                 | 38/38 passed.                                                                                                                                                                                                                                                                               |
| ZAP API scan                               | `FAIL-NEW=0`, `WARN-NEW=0`, `PASS=119`; four Informational alerts. The source contract has 68 paths/83 operations. Only `/auth/google` and `/auth/google/callback` are excluded from the generated scan copy because they redirect to Google; route parity and OAuth tests remain in scope. |
| ZAP baseline                               | 31 URLs; `FAIL-NEW=0`, `PASS=66`; two non-blocking warning classes (`10049` x10 and `10109` x2), four Informational alerts, and no COOP alert.                                                                                                                                              |
| OSV Scanner v2.2.2                         | Not freshly verified: the previous 956-package scan predates the latest dependency overrides; rerun before release.                                                                                                                                                                         |
| Trivy pinned image scan                    | Not freshly verified after dependency changes: rerun API, migration, web, PostgreSQL, and Redis image scans before release.                                                                                                                                                                 |
| Gitleaks v8.30.1                           | Inconclusive, not rerun in this follow-up: prior run scanned 202 commits and reported one likely false-positive historical alert in refresh-token retention prose; Git reports 353 reachable commits, so complete all-ref coverage remains unestablished.                                   |
| pnpm audit                                 | `corepack pnpm audit --audit-level=low`: passed with `No known vulnerabilities found` after the cross-spawn, Engine.IO, and minimatch overrides.                                                                                                                                            |
| API route contract parity                  | Passed: all 83 runtime method/path pairs match the 68-path OpenAPI source contract, including OAuth routes retained in source.                                                                                                                                                              |
| 200-RSVP k6 scenario                       | 200/200 succeeded, 0 invalid responses; RSVP p50 4.41s/p95 4.46s. Transaction acquisition p50 1.737s/p95 3.489s; event-row lock query p50 170ms/p95 257ms; user-row lock query p50 1.5ms/p95 3.8ms; remaining work/commit p50 19ms/p95 35.4ms.                                              |

The final ZAP API run also confirmed unauthenticated `/api/v1/metrics` returns
the masked 404. A prior local scan found a 500 because the TSX E2E server
lacked `MetricsController` decorator metadata; the test harness metadata and
local smoke assertion now cover this path. The current API scan has no
warnings or failures. Baseline notices concern response cacheability and
missing robots/sitemap routes, not the former COOP policy.
