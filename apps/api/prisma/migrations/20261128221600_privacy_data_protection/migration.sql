DROP INDEX "users_email_key";
DROP INDEX "users_google_subject_key";

CREATE EXTENSION IF NOT EXISTS pgcrypto;
UPDATE "users"
SET "google_subject" = 'sha256:' || encode(digest(convert_to("google_subject", 'UTF8'), 'sha256'), 'hex');

CREATE INDEX "users_email_idx" ON "users"("email");
CREATE INDEX "users_google_subject_idx" ON "users"("google_subject");
CREATE UNIQUE INDEX "users_email_active_key"
    ON "users"("email")
    WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "users_google_subject_active_key"
    ON "users"("google_subject")
    WHERE "deleted_at" IS NULL;

ALTER TABLE "users"
    ADD COLUMN "deletion_requested_at" TIMESTAMPTZ(3);

ALTER TABLE "rsvps"
    ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "rsvps"
    DROP CONSTRAINT "rsvps_user_id_fkey";
ALTER TABLE "rsvps"
    ADD CONSTRAINT "rsvps_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TYPE "privacy_consent_type" AS ENUM ('ATTENDEE_NAME_VISIBILITY', 'PRIVACY_NOTICE');
CREATE TABLE "privacy_consents" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" "privacy_consent_type" NOT NULL,
    "action" "notification_consent_action" NOT NULL,
    "source" VARCHAR(64) NOT NULL,
    "notice_version" VARCHAR(32),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "privacy_consents_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "privacy_consents_user_id_type_created_at_idx"
    ON "privacy_consents"("user_id", "type", "created_at");
ALTER TABLE "privacy_consents"
    ADD CONSTRAINT "privacy_consents_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "push_subscriptions"
    ADD COLUMN "expires_at" TIMESTAMPTZ(3);
CREATE INDEX "push_subscriptions_expires_at_updated_at_idx"
    ON "push_subscriptions"("expires_at", "updated_at");
ALTER TABLE "push_subscriptions"
    ADD COLUMN "endpoint_hash" CHAR(64);
UPDATE "push_subscriptions"
SET "endpoint_hash" = encode(digest(convert_to("endpoint", 'UTF8'), 'sha256'), 'hex');
ALTER TABLE "push_subscriptions"
    ALTER COLUMN "endpoint_hash" SET NOT NULL,
    ALTER COLUMN "endpoint" TYPE VARCHAR(4096),
    ALTER COLUMN "p256dh" TYPE VARCHAR(512),
    ALTER COLUMN "auth" TYPE VARCHAR(512);
DROP INDEX "push_subscriptions_endpoint_key";
CREATE UNIQUE INDEX "push_subscriptions_endpoint_hash_key"
    ON "push_subscriptions"("endpoint_hash");

CREATE TYPE "admin_account_deletion_status" AS ENUM (
    'PENDING',
    'APPROVED',
    'COMPLETED',
    'REJECTED',
    'EXPIRED'
);
CREATE TABLE "admin_account_deletion_requests" (
    "id" UUID NOT NULL,
    "target_user_id" UUID NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "status" "admin_account_deletion_status" NOT NULL DEFAULT 'PENDING',
    "reason" VARCHAR(1000) NOT NULL,
    "approval_reason" VARCHAR(1000),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    CONSTRAINT "admin_account_deletion_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "admin_account_deletion_requests_status_expires_at_idx"
    ON "admin_account_deletion_requests"("status", "expires_at");
CREATE INDEX "admin_account_deletion_requests_target_user_id_created_at_idx"
    ON "admin_account_deletion_requests"("target_user_id", "created_at");
ALTER TABLE "admin_account_deletion_requests"
    ADD CONSTRAINT "admin_account_deletion_requests_target_user_id_fkey"
    FOREIGN KEY ("target_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "admin_account_deletion_requests"
    ADD CONSTRAINT "admin_account_deletion_requests_requested_by_id_fkey"
    FOREIGN KEY ("requested_by_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "admin_account_deletion_requests"
    ADD CONSTRAINT "admin_account_deletion_requests_approved_by_id_fkey"
    FOREIGN KEY ("approved_by_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
