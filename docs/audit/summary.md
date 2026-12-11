# Independent Security Re-review — Executive Summary

**Re-test date:** 2026-12-11
**Reviewed commit:** `c7ae134` (working-tree fixes are uncommitted)
**Scope:** F-01–F-09 and database-pool exhaustion; related privacy, authorization, concurrency, and lifecycle patterns; integration, browser, static-analysis, dependency, image, and Compose results.

## Decision: NO-GO for a pilot with real students

The implementation fixes F-01–F-05 and F-07–F-09, and pool-exhaustion handling passed its regression. The full integration suite and production-like Compose smoke passed. F-06 remains **PARTIAL**: restore now requires a valid tombstone file and executes dry-run/apply before reporting success, but an independently retained production tombstone feed has not been provisioned or verified. Do not restore or return a database to service until this control is independently available and exercised.

### Exact conditions before reconsidering a limited pilot

1. Provision an independently retained, access-controlled deletion-tombstone ledger/feed. Demonstrate a restore from a backup predating a real deletion, verify replay anonymizes the deleted account, verify replay idempotence, and keep the restored database isolated until all checks pass.
2. Have an operator verify production Google OAuth domain restrictions, managed PostgreSQL and Redis certificate verification/CA rotation, object-storage IAM/KMS/bucket policy, mail-provider configuration, secret storage, and GitHub branch protection/approvals.
3. Review the remaining retention gap for `admin_role_grant_requests` and `admin_account_deletion_requests`; define and implement a retention policy before storing production data beyond the pilot's approved period.

## Retest status

| Item                                        | Status                               | Evidence                                                                                                                                                                    |
| ------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-01 opted-out manual lookup                | **FIXED**                            | Prior live probe returned the same empty response as no-match while ticket scan remained valid; regression passed.                                                          |
| F-02 organizer grant/revoke race            | **FIXED**                            | 50-iteration concurrent integration regression passed; prior live concurrent probe retained consistent organizer role and membership.                                       |
| F-03 verification response fields           | **FIXED for reported disclosure**    | Allowlisted DTO regression passed; prior live probe confirmed `verificationReason` absent for student member and present for admin.                                         |
| F-04 cancelled RSVP export and audit IP     | **FIXED**                            | Export/audit regressions passed; prior live probe showed organizer export omitted cancelled RSVP and audit rows had `actor_ip`.                                             |
| F-05 suspension and private-event lifecycle | **FIXED**                            | New integration regressions cover in-progress event cancellation/dashboard denial and authorized ticket/check-in for existing RSVPs to private events.                      |
| F-06 deletion tombstones after restore      | **PARTIAL**                          | Restore wrapper fails closed without a valid file and runs dry-run/apply. Compose restore test proved re-anonymization and idempotence; production feed remains unverified. |
| F-07 refresh/logout rate limiting           | **FIXED**                            | Controller regressions prove dedicated per-IP limit enforcement before session-store lookup; production default is 120/min.                                                 |
| F-08 club follow eligibility                | **FIXED**                            | Integration regression verifies only verified clubs can be followed and suspended clubs can still be unfollowed.                                                            |
| F-09 masked 404 parity                      | **FIXED**                            | Unit regression compares admin-only and unmatched 404 response status/body/headers.                                                                                         |
| Database pool exhaustion                    | **FIXED for tested pg-pool timeout** | Prior live probe observed 24 HTTP 503 responses with `Retry-After: 5`; exception-filter regression passed.                                                                  |

## Checks and execution results

| Check                                              | Result                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RUN_E2E=1 bash scripts/test-integration-local.sh` | **PASS**, exit 0: 8 API integration files, 143/143 tests.                                                                                                                                                                                                                                 |
| Playwright                                         | **PASS**, 38/38 tests.                                                                                                                                                                                                                                                                    |
| k6 scenarios                                       | **PASS**: RSVP 202/202 checks; check-in 52/52; login/refresh 402/402; dashboard sockets 52/52.                                                                                                                                                                                            |
| Semgrep                                            | **PASS with one rule timeout**: 112 rules, 319 files, 0 findings; SSRF rule timed out on `rsvps.integration.ts`.                                                                                                                                                                          |
| ZAP API                                            | **PASS**: 119 PASS, 0 FAIL, 0 WARN.                                                                                                                                                                                                                                                       |
| ZAP baseline                                       | **PASS with warnings**: 66 PASS, 0 FAIL, 2 WARN.                                                                                                                                                                                                                                          |
| `scripts/smoke-compose-prod-like.sh`               | **PASS**, exit 0: non-root/read-only containers, private database/cache ports, readiness, migration separation, TLS backup/restore, deletion replay, re-anonymization, and idempotence.                                                                                                   |
| Full workspace build / API typecheck               | **PASS** in the integration run; API typecheck also passed separately.                                                                                                                                                                                                                    |
| Gitleaks full history, OSV, Trivy                  | Results reported in the preceding re-review were Gitleaks 0 leaks (227 commits), OSV 0 issues (956 packages), and 0 fixable HIGH/CRITICAL across five images. These scans were **not rerun after the current code-only changes**, so they are not claimed as current post-change results. |
| `pnpm audit`                                       | Not rerun during the current implementation task. No dependency manifest or lockfile changes were made.                                                                                                                                                                                   |

The first integration attempt throttled the synthetic 200-VU refresh setup at the production 120/min default. The production default was retained; only the local synthetic load-test process uses the validated maximum of 600/min for that shared-IP test setup. The rerun completed successfully without changing thresholds or expected statuses.

## Residual risks

- **F-06 operational dependency:** Application restore is fail-closed, but the platform does not provision or verify the independent production tombstone feed. An incomplete or stale feed cannot protect deletions absent from it.
- The full-history Gitleaks, OSV, Trivy, and pnpm audit results were not refreshed after the implementation changes. No dependencies were added or changed.
- Semgrep completed with zero findings but one SSRF rule timed out; this is not equivalent to that rule passing on the timed-out file.
- `admin_role_grant_requests` and `admin_account_deletion_requests` still have no automated retention purge.
- Trivy's previous policy run used `--ignore-unfixed`; it does not establish zero total vulnerabilities.

## Not verified

- Production cloud account state: Google OAuth consent/domain configuration, AWS/object-storage IAM/KMS policies, live managed PostgreSQL/Redis CA configuration and rotation, mail-provider delivery/DNS, WAF settings, secrets-manager permissions, and GitHub branch protections/approvals.
- Production restore using the actual independently retained deletion feed.
- Fresh post-change full-history Gitleaks, OSV, Trivy on the rebuilt images, and `pnpm audit`.
- The timed-out Semgrep SSRF rule on `rsvps.integration.ts`.
- Live external Web Push delivery and exhaustive authorization combinations over every REST route and Socket.IO event; the current tests and earlier targeted probes do not prove all combinations.
- Vulnerabilities excluded by Trivy's `--ignore-unfixed` policy.
