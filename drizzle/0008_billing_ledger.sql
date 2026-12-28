CREATE TABLE "billing_financial_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid,
	"provider" text NOT NULL,
	"provider_event_id" text,
	"dedupe_key" text NOT NULL,
	"type" text NOT NULL,
	"payment_id" uuid,
	"payment_intent_id" uuid,
	"subscription_id" uuid,
	"renewal_id" uuid,
	"amount_minor" bigint,
	"currency" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_financial_events_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "billing_financial_events_amount_nonnegative" CHECK ("billing_financial_events"."amount_minor" IS NULL OR "billing_financial_events"."amount_minor" >= 0),
	CONSTRAINT "billing_financial_events_currency_len" CHECK ("billing_financial_events"."currency" IS NULL OR char_length("billing_financial_events"."currency") = 3),
	CONSTRAINT "billing_financial_events_amount_currency_pair" CHECK (("billing_financial_events"."amount_minor" IS NULL) = ("billing_financial_events"."currency" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "billing_paid_periods" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"subscription_id" uuid,
	"payment_id" uuid,
	"renewal_id" uuid,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_paid_periods_time_order" CHECK ("billing_paid_periods"."end_at" > "billing_paid_periods"."start_at"),
	CONSTRAINT "billing_paid_periods_source_xor" CHECK (("billing_paid_periods"."payment_id" IS NOT NULL) <> ("billing_paid_periods"."renewal_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "billing_payment_intents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_payment_intent_id" text,
	"offer_id" text,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"payment_url" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_payment_intents_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "billing_payment_intents_amount_nonnegative" CHECK ("billing_payment_intents"."amount_minor" >= 0),
	CONSTRAINT "billing_payment_intents_currency_len" CHECK (char_length("billing_payment_intents"."currency") = 3)
);
--> statement-breakpoint
CREATE TABLE "billing_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"payment_intent_id" uuid,
	"renewal_id" uuid,
	"subscription_id" uuid,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_payments_amount_nonnegative" CHECK ("billing_payments"."amount_minor" >= 0),
	CONSTRAINT "billing_payments_currency_len" CHECK (char_length("billing_payments"."currency") = 3),
	CONSTRAINT "billing_payments_source_xor" CHECK (("billing_payments"."payment_intent_id" IS NOT NULL) <> ("billing_payments"."renewal_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "billing_renewals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid,
	"provider" text NOT NULL,
	"provider_renewal_id" text NOT NULL,
	"subscription_id" uuid,
	"status" text DEFAULT 'unknown' NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_renewals_amount_nonnegative" CHECK ("billing_renewals"."amount_minor" >= 0),
	CONSTRAINT "billing_renewals_currency_len" CHECK (char_length("billing_renewals"."currency") = 3),
	CONSTRAINT "billing_renewals_attempts_nonnegative" CHECK ("billing_renewals"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "billing_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_subscription_id" text NOT NULL,
	"offer_id" text,
	"first_payment_intent_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"access_ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing_financial_events" ADD CONSTRAINT "billing_financial_events_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_financial_events" ADD CONSTRAINT "billing_financial_events_payment_id_billing_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."billing_payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_financial_events" ADD CONSTRAINT "billing_financial_events_payment_intent_id_billing_payment_intents_id_fk" FOREIGN KEY ("payment_intent_id") REFERENCES "public"."billing_payment_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_financial_events" ADD CONSTRAINT "billing_financial_events_subscription_id_billing_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."billing_subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_financial_events" ADD CONSTRAINT "billing_financial_events_renewal_id_billing_renewals_id_fk" FOREIGN KEY ("renewal_id") REFERENCES "public"."billing_renewals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_paid_periods" ADD CONSTRAINT "billing_paid_periods_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_paid_periods" ADD CONSTRAINT "billing_paid_periods_subscription_id_billing_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."billing_subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_paid_periods" ADD CONSTRAINT "billing_paid_periods_payment_id_billing_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."billing_payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_paid_periods" ADD CONSTRAINT "billing_paid_periods_renewal_id_billing_renewals_id_fk" FOREIGN KEY ("renewal_id") REFERENCES "public"."billing_renewals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payment_intents" ADD CONSTRAINT "billing_payment_intents_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_payment_intent_id_billing_payment_intents_id_fk" FOREIGN KEY ("payment_intent_id") REFERENCES "public"."billing_payment_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_renewal_id_billing_renewals_id_fk" FOREIGN KEY ("renewal_id") REFERENCES "public"."billing_renewals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_subscription_id_billing_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."billing_subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_renewals" ADD CONSTRAINT "billing_renewals_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_renewals" ADD CONSTRAINT "billing_renewals_subscription_id_billing_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."billing_subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD CONSTRAINT "billing_subscriptions_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD CONSTRAINT "billing_subscriptions_first_payment_intent_id_billing_payment_intents_id_fk" FOREIGN KEY ("first_payment_intent_id") REFERENCES "public"."billing_payment_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_financial_events_account_idx" ON "billing_financial_events" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "billing_financial_events_payment_idx" ON "billing_financial_events" USING btree ("payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_paid_periods_payment_uq" ON "billing_paid_periods" USING btree ("payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_paid_periods_renewal_uq" ON "billing_paid_periods" USING btree ("renewal_id");--> statement-breakpoint
CREATE INDEX "billing_paid_periods_account_idx" ON "billing_paid_periods" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payment_intents_provider_external_uq" ON "billing_payment_intents" USING btree ("provider","provider_payment_intent_id");--> statement-breakpoint
CREATE INDEX "billing_payment_intents_account_idx" ON "billing_payment_intents" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payments_payment_intent_uq" ON "billing_payments" USING btree ("payment_intent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payments_renewal_uq" ON "billing_payments" USING btree ("renewal_id");--> statement-breakpoint
CREATE INDEX "billing_payments_account_idx" ON "billing_payments" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_renewals_provider_external_uq" ON "billing_renewals" USING btree ("provider","provider_renewal_id");--> statement-breakpoint
CREATE INDEX "billing_renewals_subscription_idx" ON "billing_renewals" USING btree ("subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_subscriptions_provider_external_uq" ON "billing_subscriptions" USING btree ("provider","provider_subscription_id");--> statement-breakpoint
CREATE INDEX "billing_subscriptions_account_idx" ON "billing_subscriptions" USING btree ("account_id");