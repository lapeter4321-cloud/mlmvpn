CREATE TABLE "referral_edges" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"parent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_edges_not_self" CHECK ("referral_edges"."account_id" <> "referral_edges"."parent_id")
);
--> statement-breakpoint
CREATE TABLE "referral_history" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"previous_parent_id" uuid,
	"new_parent_id" uuid,
	"action" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "referral_edges" ADD CONSTRAINT "referral_edges_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_edges" ADD CONSTRAINT "referral_edges_parent_id_users_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_history" ADD CONSTRAINT "referral_history_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_history" ADD CONSTRAINT "referral_history_previous_parent_id_users_id_fk" FOREIGN KEY ("previous_parent_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_history" ADD CONSTRAINT "referral_history_new_parent_id_users_id_fk" FOREIGN KEY ("new_parent_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "referral_edges_parent_id_idx" ON "referral_edges" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "referral_history_account_id_idx" ON "referral_history" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "referral_history_created_at_idx" ON "referral_history" USING btree ("created_at");