CREATE TABLE "x_mentions" (
	"post_id" text PRIMARY KEY NOT NULL,
	"author_account_id" text NOT NULL,
	"author_handle" text NOT NULL,
	"recipient_account_id" text NOT NULL,
	"recipient_handle" text NOT NULL,
	"amount_units" numeric(78, 0) NOT NULL,
	"conversation_id" text NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"payment_id" uuid,
	"reply_post_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x_mentions_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "x_mentions_status_known" CHECK ("x_mentions"."status" in ('pending', 'paid', 'refused', 'ignored')),
	CONSTRAINT "x_mentions_amount_positive" CHECK ("x_mentions"."amount_units" > 0),
	CONSTRAINT "x_mentions_id_formats" CHECK (post_id ~ '^[0-9]{1,19}$' and author_account_id ~ '^[0-9]{1,19}$' and recipient_account_id ~ '^[0-9]{1,19}$' and conversation_id ~ '^[0-9]{1,19}$' and (reply_post_id is null or reply_post_id ~ '^[0-9]{1,19}$')),
	CONSTRAINT "x_mentions_paid_has_payment" CHECK ("x_mentions"."status" <> 'paid' or "x_mentions"."payment_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "x_replies_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "x_mentions" ADD CONSTRAINT "x_mentions_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "x_mentions_pending" ON "x_mentions" USING btree ("created_at") WHERE "x_mentions"."status" = 'pending';