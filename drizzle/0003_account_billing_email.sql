ALTER TABLE "users" ADD COLUMN "billing_email" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_status_check" CHECK ("users"."status" in ('active', 'deleted'));