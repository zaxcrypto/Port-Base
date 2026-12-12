ALTER TABLE "gateway_deposits" ADD COLUMN IF NOT EXISTS "idempotency_key" text;
ALTER TABLE "gateway_mints" ADD COLUMN IF NOT EXISTS "idempotency_key" text;

CREATE UNIQUE INDEX IF NOT EXISTS "gateway_deposits_user_mode_idem_uidx" ON "gateway_deposits" ("user_id", "network_mode", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "gateway_mints_user_mode_idem_uidx" ON "gateway_mints" ("user_id", "network_mode", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "rate_limits_window_start_idx" ON "rate_limits" ("window_start");
CREATE INDEX IF NOT EXISTS "payments_mode_status_created_idx" ON "payments" ("network_mode", "status", "created_at");
CREATE INDEX IF NOT EXISTS "payments_mode_recipient_created_idx" ON "payments" ("network_mode", "recipient_user_id", "created_at") WHERE "recipient_user_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "payments_mode_held_expires_idx" ON "payments" ("network_mode", "expires_at") WHERE "status" = 'held';
CREATE INDEX IF NOT EXISTS "fazer_transfers_sender_mode_created_idx" ON "fazer_transfers" ("sender_user_id", "network_mode", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "fazer_transfers_recipient_mode_created_idx" ON "fazer_transfers" ("recipient_user_id", "network_mode", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "bridge_transfers_user_mode_created_idx" ON "bridge_transfers" ("user_id", "network_mode", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "bridge_transfers_mode_burned_auto_idx" ON "bridge_transfers" ("network_mode", "next_attempt_at", "created_at") WHERE "status" = 'burned' AND "is_manual_claim" = false;
CREATE INDEX IF NOT EXISTS "gateway_mints_mode_attested_retry_idx" ON "gateway_mints" ("network_mode", "retry_count", "created_at") WHERE "status" = 'attested' AND "use_forwarder" = false;
CREATE INDEX IF NOT EXISTS "notifications_user_mode_unread_idx" ON "notifications" ("user_id", "network_mode", "created_at" DESC) WHERE "read_at" IS NULL;
CREATE INDEX IF NOT EXISTS "chat_messages_conv_unread_idx" ON "chat_messages" ("conversation_id", "sender_id", "created_at") WHERE "read_at" IS NULL AND "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "chat_calls_status_created_idx" ON "chat_calls" ("status", "created_at") WHERE "status" IN ('ringing', 'accepted');
CREATE INDEX IF NOT EXISTS "chat_call_signals_created_at_idx" ON "chat_call_signals" ("created_at");
CREATE INDEX IF NOT EXISTS "farcaster_sign_ins_expires_at_idx" ON "farcaster_sign_ins" ("expires_at");
CREATE INDEX IF NOT EXISTS "x_oauth_flows_expires_at_idx" ON "x_oauth_flows" ("expires_at");
CREATE INDEX IF NOT EXISTS "x_claim_sessions_expires_at_idx" ON "x_claim_sessions" ("expires_at");
