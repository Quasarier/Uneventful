# Deployment secrets

Production and staging credentials belong only in the platform secret manager
or workload-identity service. Do not copy production values into `.env`,
container build arguments, images, GitHub logs, or repository variables.
`.env.example` contains local-only placeholders and is never a source of
production credentials. Startup rejects the documented placeholder patterns,
short secrets, missing production proxy configuration, passwordless Redis, the
migration database role, and test-only flags.

Generate secret material in a controlled operator environment and write it
directly to the secret manager. Avoid command history, shell tracing, tickets,
and chat. The commands below print secret material; run them only in a secure
terminal and capture output directly into the secret manager.

| Secret / setting                                                                                                   | Purpose and minimum                                                                                                                                                                                                          | Generation or source                                                                                                                                                                                         | Where it lives                                                                                                | Rotation and loss impact                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_PRIVATE_KEY_B64`, `JWT_PUBLIC_KEY_B64`, `JWT_KEY_ID`                                                          | RSA 2048-bit or stronger access-token signing and verification. Each key has a unique, non-secret `kid`.                                                                                                                     | `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out jwt-private.pem`; derive the public key with `openssl pkey -in jwt-private.pem -pubout -out jwt-public.pem`; base64-encode the PEM files. | Platform secret manager; separate key sets for staging and production.                                        | Introduce a new current key and retain the prior public key and `kid` while old access tokens remain valid. Remove the prior key only after the maximum access-token lifetime and clock skew. Losing the private key prevents signing; losing an active public key makes its tokens unverifiable. |
| `TICKET_SIGNING_PRIVATE_KEY_B64`, `TICKET_SIGNING_PUBLIC_KEY_B64`, `TICKET_SIGNING_KEY_ID`                         | Ed25519 ticket signing; private and public keys are separate.                                                                                                                                                                | `openssl genpkey -algorithm ED25519 -out ticket-private.pem`; derive with `openssl pkey -in ticket-private.pem -pubout -out ticket-public.pem`; encode the DER keys as base64.                               | Platform secret manager; separate key sets for staging and production.                                        | Keep the old public key configured until every ticket signed by it has expired. Losing the private key prevents new ticket issuance; losing the public key prevents check-in of tickets it signed.                                                                                                |
| `SESSION_SECRET`                                                                                                   | Minimum 32 random bytes for OAuth/session-state signing.                                                                                                                                                                     | `openssl rand -base64 32`                                                                                                                                                                                    | Platform secret manager; separate values by environment.                                                      | Rotation can invalidate in-flight OAuth transactions. Loss prevents state verification; users must restart login.                                                                                                                                                                                 |
| `METRICS_BEARER_TOKEN`                                                                                             | Private metrics scrape credential; minimum 32 random bytes.                                                                                                                                                                  | `openssl rand -base64 32`                                                                                                                                                                                    | Platform secret manager; grant only to the monitoring collector.                                              | Rotate the collector and API configuration together. Loss blocks metrics scraping until rotated.                                                                                                                                                                                                  |
| `NOTIFICATION_UNSUBSCRIBE_SECRET`                                                                                  | Independent HMAC key, minimum 32 random bytes.                                                                                                                                                                               | `openssl rand -base64 32`                                                                                                                                                                                    | Platform secret manager; separate values by environment.                                                      | Existing unsubscribe links become invalid if the key changes before a key-ring implementation is enabled; issue fresh links. Loss invalidates outstanding links.                                                                                                                                  |
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_VAPID_SUBJECT`                                | Web Push application-server identity. The private key is secret; public key and subject are not.                                                                                                                             | Generate with `node -e "process.stdout.write(JSON.stringify(require('web-push').generateVAPIDKeys()))"` in the API package environment.                                                                      | Platform secret manager for the private key; public key and subject may be regular environment configuration. | Subscribers must re-register when changing the public key. Loss of the private key stops push delivery; never reuse a compromised key.                                                                                                                                                            |
| `PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64`                                                                             | Current AES-256-GCM field-encryption key; exactly 32 random bytes, base64 encoded.                                                                                                                                           | `openssl rand -base64 32`                                                                                                                                                                                    | Platform secret manager with restricted access and version history; separate key per environment.             | Rotate with `PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64` and `privacy:reencrypt-push-subscriptions`; retain old keys while backups can contain ciphertext made with them. Loss of all matching keys makes those endpoints unrecoverable.                                                       |
| `PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64`                                                                    | Optional previous 32-byte push-subscription decryption key during staged rotation.                                                                                                                                           | Preserve the former current key in the secret manager; never generate a replacement for existing ciphertext.                                                                                                 | Platform secret manager, available only to API instances and the rotation job.                                | Remove only after the re-encryption dry run reports zero and the backup-retention/restore policy no longer needs it.                                                                                                                                                                              |
| Push re-encryption inputs (`PUSH_SUBSCRIPTION_OLD_ENCRYPTION_KEY_B64`, `PUSH_SUBSCRIPTION_NEW_ENCRYPTION_KEY_B64`) | Temporary aliases of the existing old and new 32-byte keys for the one-off rotation command; do not generate or persist additional key copies.                                                                               | Resolve the two versioned encryption keys from the platform secret manager into the isolated migration job.                                                                                                  | Migration job only; never expose to ordinary API processes after the rotation.                                | Remove from the job environment after verification; the underlying old key remains in secret-manager escrow until backups no longer need it.                                                                                                                                                      |
| `GOOGLE_CLIENT_SECRET`                                                                                             | OAuth confidential-client credential; use the provider-issued value and its published strength requirements (at least 24 characters accepted by startup). `GOOGLE_CLIENT_ID` is an identifier, not a secret.                 | Google Cloud Console, in the campus organization’s approved project.                                                                                                                                         | Platform secret manager; separate OAuth client and secret by environment.                                     | Create a replacement secret in the provider, deploy it, verify callback login, then revoke the former secret. Loss prevents Google login. Restrict redirect URIs to the exact HTTPS callback.                                                                                                     |
| `NOTIFICATION_EMAIL_API_KEY`                                                                                       | Email provider API credential; at least 24 characters and restricted to sending from the verified campus sender.                                                                                                             | Generate in the approved email provider.                                                                                                                                                                     | Platform secret manager; separate sender and key by environment.                                              | Deploy a replacement key, send a controlled test, then revoke the old key. Loss stops email delivery.                                                                                                                                                                                             |
| `DATABASE_URL` application password                                                                                | Runtime API connection. At least 32 random characters; the username must be the application role, never the migration role. Production URL must include `sslmode=verify-full`; API TLS also verifies the server certificate. | `openssl rand -hex 32`; set the role password through a privileged, audited database session and use a certificate-validating TLS endpoint.                                                                  | Platform secret manager; separate database identity per environment.                                          | Create/rotate the application-role password and update the secret manager before replacing API instances. Loss disconnects the API. Do not grant DDL or migration metadata access.                                                                                                                |
| `FORCE_LOGOUT_EXPECTED_DATABASE_URL`                                                                               | One-off operator safety confirmation; must exactly match the configured `DATABASE_URL`. It is a credential-bearing URL, not a separate database identity.                                                                    | Inject the same environment-specific application URL from the protected secret manager for the guarded incident command.                                                                                     | Restricted operator environment only; never pass as a command argument or print it.                           | Remove after the command. A mismatch prevents the operation from running.                                                                                                                                                                                                                         |
| `MIGRATION_DATABASE_URL` / migration-role password                                                                 | Restricted deployment-only schema migrations. At least 32 random characters. Never mount into the API runtime container.                                                                                                     | `openssl rand -hex 32`; set through a privileged database session.                                                                                                                                           | Platform secret manager, available only to the protected migration job.                                       | Rotate only in a migration/deploy window; update the deployment job credential and verify the application role remains separate. Loss blocks schema deployments.                                                                                                                                  |
| `REDIS_URL` password                                                                                               | Authenticated Redis connections; at least 32 random characters. Production must use `rediss://` with certificate verification; plaintext is limited to isolated local/test environments.                                     | `openssl rand -hex 32`; set in the managed Redis secret store.                                                                                                                                               | Platform secret manager; separate Redis credentials per environment.                                          | Use the provider’s credential rotation mechanism or a staged ACL user; replace clients before revoking the old identity. Loss disconnects clients and disrupts rate limits, realtime sessions, and queue workers.                                                                                 |
| Object-storage identity                                                                                            | Access only to `event-uploads/staging/*` and `events/*`; prefer workload identity/role credentials over static keys.                                                                                                         | Create an instance/task role with `infra/aws/s3-api-role-policy.json`; if a platform requires static credentials, generate an IAM access key only for a dedicated least-privilege identity.                  | Workload identity is preferred. Any unavoidable static key belongs in the platform secret manager.            | Add a second restricted identity, deploy it, verify object read/write/delete, then revoke the first. Loss stops uploads and object access. Never grant bucket administration or listing to the API.                                                                                               |
| Backup encryption key                                                                                              | AES-256-GCM encryption for PostgreSQL backup artifacts; exactly 32 random bytes. Keep separately from database and application keys.                                                                                         | `openssl rand -base64 32`                                                                                                                                                                                    | Platform secret manager with access limited to backup/restore operators; separately escrowed from backups.    | Re-encrypt existing backups before retiring the old key. Losing a key makes backups using it unrecoverable.                                                                                                                                                                                       |

The database and Redis URLs contain credentials. Restrict access to the resolved
secret values and redact connection strings in telemetry. Staging and production
must use separate provider projects, databases, Redis instances, bucket/KMS
keys, OAuth clients, email credentials, JWT/ticket keys, and backup keys.

## Managed PostgreSQL and Redis TLS

Production database and Redis connections must use certificate-validated TLS.
Obtain each provider's current CA bundle from its authenticated control plane or
official certificate endpoint; verify its published fingerprint through a
separate trusted channel. Store the bundle as protected deployment
configuration (not in the image or repository), and mount it read-only into the
API, migration job, backup/restore job, and any operator job that connects to
that service.

Use `/run/uneventful-tls/postgres-ca.pem` for
`DATABASE_TLS_CA_CERT_PATH`, and set the PostgreSQL URL's `sslrootcert` query
parameter to that exact path with `sslmode=verify-full`. The host in the URL
must match a DNS name in the database server certificate. The migration URL
must use the same TLS settings. Use `/run/uneventful-tls/redis-ca.pem` for
`REDIS_TLS_CA_CERT_PATH`; configure `REDIS_URL` with the provider's `rediss://`
endpoint. Do not disable hostname or chain verification to work around an
incorrect endpoint or CA.

For CA rotation, first publish a bundle containing both the currently trusted
and replacement CA certificates. Roll it out to API, migration, backup, and
operator workloads and verify readiness and TLS connections. Rotate the
provider's server certificate only after all clients trust the replacement.
After the provider confirms that no endpoint uses the old CA, remove the old
certificate in a later deployment. Apply this process independently to
PostgreSQL and Redis, and keep a rollback bundle available during the overlap.
Never replace a CA bundle in place without retaining the prior version for
rollback.

## Secret handling controls

- CI test credentials are generated per run and never reused in deployments.
- Container build contexts exclude `.env*` (except the non-secret example); no
  Dockerfile accepts secret build arguments.
- Production API runtime receives only application credentials and workload
  identity. The migration role is mounted only in the one-shot migration job.
- Give operators least-privilege access, require MFA, audit secret reads, and
  alert on unusual access or export.
- Keep break-glass values in a separate, access-logged vault with a documented
  dual-approval procedure.

## Zero-downtime rotation procedures

Rotate through the platform secret manager; never place the values in a
migration, image, workflow output, or command-line argument.

- **JWT signing keys:** generate a new RSA keypair and `kid`. Deploy the new
  private/public pair as current and the former public key plus former `kid`
  as previous. After the maximum access-token lifetime plus clock skew, remove
  the previous key. New access tokens use the current `kid`; removing the
  previous key invalidates any remaining tokens signed by it.
- **Ticket signing keys:** deploy the new Ed25519 pair as current and the old
  public key/`kid` as previous. Keep the old public key until every ticket
  issued with it has expired, including the two-hour ticket expiry grace;
  then remove it. Losing the only verifier key prevents check-in for tickets
  signed by that key.
- **Unsubscribe key:** the current implementation has one active key, not a
  verification key ring. Coordinate a short cutover that issues fresh
  unsubscribe links and accepts that links already sent may stop working.
  Do not claim seamless rotation until a versioned key ring is implemented.
- **VAPID keys:** configure the replacement private/public pair, roll the
  application, and expect existing browser subscriptions to require
  re-registration after the public key changes. Verify delivery before
  retiring the old pair.
- **Push-subscription encryption key:** first deploy the dual-key-capable API
  everywhere with the old key current and the new key configured as previous.
  Complete any remaining legacy-plaintext migration with
  `privacy:encrypt-push-subscriptions` before changing the current key.
  Then switch instances to the new key current and old key previous; both
  configurations can decrypt either ciphertext while the rollout proceeds.
  After every instance writes with the new current key, run
  `pnpm --filter @uneventful/api run privacy:reencrypt-push-subscriptions`
  with `PUSH_SUBSCRIPTION_OLD_ENCRYPTION_KEY_B64` and
  `PUSH_SUBSCRIPTION_NEW_ENCRYPTION_KEY_B64` from the protected secret
  environment. The default is a read-only dry run; inspect its count, then run
  with `-- --apply`. Repeat the dry run and require zero remaining records
  before removing the previous key. The operation is batch-transactional and
  idempotent: rows already decryptable by the new key are left unchanged.
  Retain the old key while any encrypted database backup may contain
  old-key ciphertext, or re-encrypt restored data before serving it. Losing
  every matching key makes those endpoints unrecoverable.
- **OAuth, database, Redis, storage, email, session, and backup credentials:**
  use overlapping credentials where the issuer supports them. Add the new
  credential to the secret manager, deploy and verify all consumers, then
  revoke the old credential. For single-value credentials without issuer-side
  overlap, schedule a coordinated cutover and validate login, queue, storage,
  backup, or restore behavior before closing the change.

Record only key identifiers, rotation timestamps, operator approvals, and
validation results in the change record; never record key values.
