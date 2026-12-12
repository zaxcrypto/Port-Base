CREATE TABLE "chat_call_signals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "chat_call_signals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"call_id" uuid NOT NULL,
	"from_user_id" text NOT NULL,
	"to_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_call_signals_kind_known" CHECK ("chat_call_signals"."kind" in ('offer', 'answer', 'ice', 'renegotiate'))
);
--> statement-breakpoint
CREATE TABLE "chat_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"caller_id" text NOT NULL,
	"callee_id" text NOT NULL,
	"status" text DEFAULT 'ringing' NOT NULL,
	"caller_key_version" integer DEFAULT 1 NOT NULL,
	"callee_key_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"end_reason" text,
	CONSTRAINT "chat_calls_status_known" CHECK ("chat_calls"."status" in ('ringing', 'accepted', 'ended', 'declined', 'missed', 'cancelled', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "call_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_call_signals" ADD CONSTRAINT "chat_call_signals_call_id_chat_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."chat_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_call_signals" ADD CONSTRAINT "chat_call_signals_from_user_id_users_id_fk" FOREIGN KEY ("from_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_call_signals" ADD CONSTRAINT "chat_call_signals_to_user_id_users_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_calls" ADD CONSTRAINT "chat_calls_conversation_id_chat_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."chat_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_calls" ADD CONSTRAINT "chat_calls_caller_id_users_id_fk" FOREIGN KEY ("caller_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_calls" ADD CONSTRAINT "chat_calls_callee_id_users_id_fk" FOREIGN KEY ("callee_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_call_signals_call_to" ON "chat_call_signals" USING btree ("call_id","to_user_id","id");--> statement-breakpoint
CREATE INDEX "chat_calls_caller_status" ON "chat_calls" USING btree ("caller_id","status");--> statement-breakpoint
CREATE INDEX "chat_calls_callee_status" ON "chat_calls" USING btree ("callee_id","status");--> statement-breakpoint
CREATE INDEX "chat_calls_conv_created" ON "chat_calls" USING btree ("conversation_id","created_at");--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_call_id_chat_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."chat_calls"("id") ON DELETE set null ON UPDATE no action;