-- GitHub (#99) joins the platform checks. The link tables from before identities (#98) go, with the
-- functions that mirrored the old version's writes during that deploy: the version running now never
-- reads or writes them.
ALTER TABLE "farcaster_identities" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "x_identities" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "farcaster_identities" CASCADE;--> statement-breakpoint
DROP TABLE "x_identities" CASCADE;--> statement-breakpoint
ALTER TABLE "x_claim_sessions" DROP CONSTRAINT "x_claim_sessions_platform_known";--> statement-breakpoint
ALTER TABLE "identities" DROP CONSTRAINT "identities_platform_known";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_recipient_platform_known";--> statement-breakpoint
ALTER TABLE "x_oauth_flows" DROP CONSTRAINT "x_oauth_flows_platform_known";--> statement-breakpoint
ALTER TABLE "x_claim_sessions" ADD CONSTRAINT "x_claim_sessions_platform_known" CHECK ("x_claim_sessions"."platform" in ('x', 'farcaster', 'github'));--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_platform_known" CHECK ("identities"."platform" in ('x', 'farcaster', 'github'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recipient_platform_known" CHECK ("payments"."recipient_platform" in ('x', 'farcaster', 'github'));--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD CONSTRAINT "x_oauth_flows_platform_known" CHECK ("x_oauth_flows"."platform" in ('x', 'farcaster', 'github'));--> statement-breakpoint
DROP FUNCTION IF EXISTS "mirror_x_identity"();--> statement-breakpoint
DROP FUNCTION IF EXISTS "mirror_farcaster_identity"();
