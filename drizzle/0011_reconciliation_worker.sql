CREATE TABLE "integration_incident_history" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"incident_id" uuid NOT NULL,
	"action" text NOT NULL,
	"note" text,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD COLUMN "next_charge_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integration_incidents" ADD COLUMN "resolution_note" text;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "processing_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "last_processing_error" text;--> statement-breakpoint
ALTER TABLE "webhook_events" ADD COLUMN "next_processing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integration_incident_history" ADD CONSTRAINT "integration_incident_history_incident_id_integration_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."integration_incidents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "integration_incident_history_incident_idx" ON "integration_incident_history" USING btree ("incident_id","created_at");--> statement-breakpoint
CREATE INDEX "webhook_events_processing_idx" ON "webhook_events" USING btree ("status","processed_at","next_processing_at");