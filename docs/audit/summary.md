# Independent Security Review Summary

## Executive summary

**Recommendation: NO-GO for a limited pilot with real students at this time.**
The reported dependency advisories, API route-contract gap, and COOP exception
have been remediated in the working tree. Local checks verify the dependency
audit, route parity, strict opener policy, and OAuth completion flow. The
recommendation remains NO-GO because full-history secret-scan coverage is
unproven, the Phase 1 STRIDE model is absent, and production/provider controls
remain unverified.

This is a repository-level security review, not an ASVS certification or a
production penetration test. The selected remediation changed application
code, OpenAPI, tests, and dependency overrides. No new dependencies were
added, and no commit was created.

## Findings

| ID      | Severity | Summary                                                                                                                                                                                                                       |
| ------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SEC-002 | High     | `cross-spawn@7.1.1` remediation applied; `pnpm audit --audit-level=low` clean. [`findings.md`](./findings.md#sec-002--vulnerable-cross-spawn-version-is-forced-by-the-root-override)                                          |
| SEC-003 | Medium   | OpenAPI now covers all 83 runtime operations; normalized parity test passes. [`findings.md`](./findings.md#sec-003--api-scan-contract-omits-runtime-operations)                                                               |
| SEC-004 | Low      | API/web COOP set to `same-origin`; OAuth uses a non-authoritative BroadcastChannel signal plus server-validated refresh. [`findings.md`](./findings.md#sec-004--coop-exception-weakens-opener-isolation-on-application-pages) |
| SEC-005 | High     | Engine.IO updated to patched `6.6.13`; dependency audit clean. [`findings.md`](./findings.md#sec-005--engineio-denial-of-service-dependency-advisory)                                                                         |
| SEC-006 | Low      | Minimatch updated to patched `11.0.10`; dependency audit clean. [`findings.md`](./findings.md#sec-006--minimatch-matcher-cache-advisory)                                                                                      |

SEC-001's plaintext PostgreSQL/Redis configuration finding is resolved in code;
deployed trust chains and managed-service configuration remain unverified. No
other high-confidence remotely exploitable application vulnerability was
confirmed in the reviewed repository.

## Requirements, tests, and results

The full API unit suite was not rerun in this follow-up; the metrics-controller
unit tests (5 tests) and route-parity tests (4 tests) were run separately. The
full integration, browser, load, Semgrep, and ZAP results below were executed
after the latest remediation.

| Requirement / check                         | Test or command                                                                                                                                   | Result                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workflow file references                    | `node scripts/check-workflow-references.mjs` (run by `scripts/test-integration-local.sh`)                                                         | **Passed:** 14 references checked.                                                                                                                                                                                                                      |
| Semgrep                                     | pinned CI Semgrep 1.185.0 rules, executed with the matching local CLI because the Windows-mounted container stalled; exact scan options preserved | **Passed:** 316 tracked files, 112 rules, 0 findings.                                                                                                                                                                                                   |
| API integration and live HTTP/socket probes | `RUN_E2E=1 bash scripts/test-integration-local.sh` → API Vitest integration suite                                                                 | **Passed:** 8 files, 138/138 tests. Includes masked IDOR responses, RSVP races, refresh replay, cookie/CSRF checks, spoofed `X-Forwarded-For`, per-IP 429, and WebSocket authorization.                                                                 |
| Playwright                                  | Same runner, full `apps/web` E2E suite                                                                                                            | **Passed:** 38/38 tests.                                                                                                                                                                                                                                |
| k6 RSVP concurrency                         | Same runner, `tests/load/rsvp-burst.js`                                                                                                           | **Passed:** 200/200 RSVPs, 0 invalid responses; RSVP p50 4.41s, p95 4.46s. Transaction acquisition p50 1.737s/p95 3.489s; event-row lock query p50 170ms/p95 257ms; user-row lock query p50 1.5ms/p95 3.8ms; remaining work/commit p50 19ms/p95 35.4ms. |
| Other k6 load profiles                      | Same runner: `checkin-burst.js`, `login-refresh-burst.js`, `dashboard-sockets.js`                                                                 | **Passed:** 50/50 check-ins (p95 1.27s); 200/200 login-refresh iterations (refresh p95 1.20s); 50/50 socket joins (p95 740ms). All scenario checks passed.                                                                                              |
| ZAP API scan                                | Same runner; pinned ZAP scan uses a generated copy of the complete OpenAPI contract                                                               | **Passed:** 0 FAIL, 0 WARN, 119 PASS, four Informational alerts. Only the external Google OAuth start/callback paths are omitted from the scan copy; both remain in the source contract and route-parity tests.                                         |
| ZAP baseline scan                           | Same runner, built web application                                                                                                                | **Passed blocking thresholds:** 31 URLs, 0 FAIL, 66 PASS; two non-blocking warning classes (`10049` x10, `10109` x2); four Informational alerts. No COOP warning.                                                                                       |
| OSV                                         | OSV Scanner v2.2.2 against `pnpm-lock.yaml`                                                                                                       | **Not freshly verified:** prior 956-package result predates latest dependency overrides.                                                                                                                                                                |
| Trivy images                                | Pinned Trivy; `--ignore-unfixed --severity HIGH,CRITICAL --exit-code 1`                                                                           | **Not freshly verified after dependency changes:** rescan API, migration, web, PostgreSQL, and Redis images before release.                                                                                                                             |
| Gitleaks history                            | Gitleaks v8.30.1, redacted, `--log-opts=--all`                                                                                                    | **Inconclusive; not rerun in this follow-up:** prior scan covered 202 commits with one likely false-positive historical alert; Git reports 353 reachable commits, so all-ref coverage remains unestablished.                                            |
| Dependency audit                            | `corepack pnpm audit --audit-level=low`                                                                                                           | **Passed:** `No known vulnerabilities found` after the cross-spawn, Engine.IO, and minimatch overrides.                                                                                                                                                 |
| API route contract parity                   | `Nest route permission matrix`                                                                                                                    | **Passed:** 83 runtime method/path pairs match the 68-path OpenAPI source contract.                                                                                                                                                                     |
| Disposable services and migration setup     | Integration runner's PostgreSQL/Redis setup, migrations, constraints, role privileges, audit triggers, and seed checks                            | **Passed** as part of the 138-test integration run. Unauthenticated `/api/v1/metrics` returned the masked 404 in the runner smoke check.                                                                                                                |

These are local results. No deployment, live OAuth provider, cloud account,
or production database/Redis endpoint was accessed.

## STRIDE traceability

No Phase 1 / STRIDE threat-model document was found after searching the
repository for `STRIDE`, `Phase 1`, `phase-1`, and `threat model`. Therefore,
the review cannot enumerate the model's threats or map every threat to a
mitigation and test. Create or restore the threat model and link each threat to
an implementation control and executable test before treating threat
traceability as complete.

## Residual risks and pilot conditions

The following exact conditions should be met before reconsidering a pilot:

1. Rerun Gitleaks against a complete trusted clone and reconcile the
   202-versus-353 commit coverage discrepancy; investigate the single
   redacted historical alert before release.
2. Verify production PostgreSQL certificate validation (`sslmode=verify-full`)
   and Redis `rediss://` CA trust, plus origin/proxy and secret-manager
   settings, in the actual deployment topology.
3. Verify cloud object-storage policy, backup encryption/retention/restoration,
   and deletion/tombstone reconciliation with the relevant provider owners.
4. Restore or replace the missing Phase 1 STRIDE model and map each threat to
   an implementation control and executable test.
5. Set and meet a documented RSVP latency target: the latest local 200-request
   scenario had a 4.46-second p95, predominantly spent acquiring a
   transaction (3.49-second p95).
6. Rerun OSV and Trivy after the dependency lockfile updates, and complete
   Gitleaks coverage against a trusted full-history clone.

The data inventory correctly states that cloud/provider encryption and backup
controls cannot be verified from repository code. Human review of provider
configuration and operational readiness is required.

## Not verified

- Production deployment configuration, managed PostgreSQL/Redis CA trust,
  origin/proxy settings, cloud storage policy, and backup/deletion controls.
- Live Google OAuth/provider behavior.
- A separately authored black-box probe script; executed live integration
  tests covered the requested HTTP/socket attack cases, but were not standalone
  probes against an independently running deployed application.
- Full all-ref Gitleaks coverage: `--all` scanned 202 commits while Git reports
  353 commits reachable across refs; the historical alert is likely a false
  positive but must be reviewed.
- Fresh OSV and Trivy results after the latest lockfile changes.
- OAuth behavior with live Google accounts and the production browser
  population.
- Exhaustive compliance with every ASVS Level 2 requirement; the checklist is
  limited to repository-relevant controls and available evidence.
