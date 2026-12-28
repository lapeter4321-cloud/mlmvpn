CREATE TABLE "integration_incidents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"provider" text NOT NULL,
	"type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"account_id" uuid,
	"subscription_id" uuid,
	"provider_subscription_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"reason" text NOT NULL,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "integration_incidents_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "integration_incidents_status_check" CHECK ("integration_incidents"."status" in ('open', 'resolved'))
);
--> statement-breakpoint
ALTER TABLE "integration_incidents" ADD CONSTRAINT "integration_incidents_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_incidents" ADD CONSTRAINT "integration_incidents_subscription_id_billing_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."billing_subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "integration_incidents_status_created_idx" ON "integration_incidents" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "integration_incidents_account_idx" ON "integration_incidents" USING btree ("account_id");