ALTER TABLE "settings" ADD COLUMN "show_public_pending_on_x" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "payments_x_handle_pending_idx" ON "payments" ("recipient_platform", lower("recipient_handle"), "status") WHERE "route" = 'escrow' AND "status" IN ('pending', 'held');
