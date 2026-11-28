ALTER TABLE "push_subscriptions"
    DROP CONSTRAINT "push_subscriptions_nonempty_keys";

ALTER TABLE "push_subscriptions"
    ADD CONSTRAINT "push_subscriptions_nonempty_keys"
    CHECK (length("p256dh") BETWEEN 1 AND 512 AND length("auth") BETWEEN 1 AND 512);
