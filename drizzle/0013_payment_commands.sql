CREATE TABLE "billing_payment_commands" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"payment_intent_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"variant" text NOT NULL,
	"offer_id" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_payment_intent_id" text,
	"error_kind" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_payment_commands_payment_intent_id_unique" UNIQUE("payment_intent_id"),
	CONSTRAINT "billing_payment_commands_amount_nonnegative" CHECK ("billing_payment_commands"."amount_minor" >= 0),
	CONSTRAINT "billing_payment_commands_currency_len" CHECK (char_length("billing_payment_commands"."currency") = 3),
	CONSTRAINT "billing_payment_commands_status_check" CHECK ("billing_payment_commands"."status" in ('pending', 'succeeded', 'failed', 'unknown'))
);
--> statement-breakpoint
ALTER TABLE "billing_payment_commands" ADD CONSTRAINT "billing_payment_commands_payment_intent_id_billing_payment_intents_id_fk" FOREIGN KEY ("payment_intent_id") REFERENCES "public"."billing_payment_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payment_commands" ADD CONSTRAINT "billing_payment_commands_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_payment_commands_status_created_idx" ON "billing_payment_commands" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "billing_payment_commands_account_idx" ON "billing_payment_commands" USING btree ("account_id");