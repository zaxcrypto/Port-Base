ALTER TABLE "farcaster_sign_ins" DROP CONSTRAINT "farcaster_sign_ins_return_path";--> statement-breakpoint
ALTER TABLE "x_oauth_flows" DROP CONSTRAINT "x_oauth_flows_return_path";--> statement-breakpoint
ALTER TABLE "farcaster_sign_ins" ADD CONSTRAINT "farcaster_sign_ins_return_path" CHECK (return_path is null or return_path ~ '^/(claim(/[A-Za-z0-9_-]{43})?|instantclaim(/[a-z]+)?)$');--> statement-breakpoint
ALTER TABLE "x_oauth_flows" ADD CONSTRAINT "x_oauth_flows_return_path" CHECK (return_path is null or return_path ~ '^/(claim(/[A-Za-z0-9_-]{43})?|instantclaim(/[a-z]+)?)$');