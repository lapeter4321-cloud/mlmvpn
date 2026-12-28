CREATE TABLE "webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"provider" text NOT NULL,
	"event_id" text,
	"event_type" text,
	"event_version" integer,
	"provider_created_at" timestamp with time zone,
	"delivery_attempt" integer,
	"dedupe_key" text NOT NULL,
	"raw_body" text,
	"raw_body_base64" text NOT NULL,
	"raw_body_sha256" text NOT NULL,
	"headers" jsonb NOT NULL,
	"signature_verified" boolean DEFAULT false NOT NULL,
	"status" text NOT NULL,
	"quarantine_reason" text,
	"payload" jsonb,
	"normalized_event" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_events_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "webhook_events_status_check" CHECK ("webhook_events"."status" in ('inbox', 'quarantine')),
	CONSTRAINT "webhook_events_delivery_attempt_nonnegative" CHECK ("webhook_events"."delivery_attempt" IS NULL OR "webhook_events"."delivery_attempt" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_events_provider_event_uq" ON "webhook_events" USING btree ("provider","event_id");--> statement-breakpoint
CREATE INDEX "webhook_events_status_received_idx" ON "webhook_events" USING btree ("status","received_at");