CREATE TABLE "reconciliation_tasks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliation_tasks_attempts_nonnegative" CHECK ("reconciliation_tasks"."attempts" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliation_tasks_entity_uq" ON "reconciliation_tasks" USING btree ("task_type","entity_id");--> statement-breakpoint
CREATE INDEX "reconciliation_tasks_due_idx" ON "reconciliation_tasks" USING btree ("task_type","blocked","next_attempt_at");