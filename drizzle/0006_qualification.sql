CREATE TABLE "account_qualification" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"qualified" boolean NOT NULL,
	"reason" text NOT NULL,
	"paid_active" boolean NOT NULL,
	"qualified_direct_referrals" integer NOT NULL,
	"evaluated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "qualification_history" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"qualified" boolean NOT NULL,
	"reason" text NOT NULL,
	"paid_active" boolean NOT NULL,
	"qualified_direct_referrals" integer NOT NULL,
	"evaluated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_qualification" ADD CONSTRAINT "account_qualification_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qualification_history" ADD CONSTRAINT "qualification_history_account_id_users_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_qualification_qualified_idx" ON "account_qualification" USING btree ("qualified");--> statement-breakpoint
CREATE INDEX "qualification_history_account_id_idx" ON "qualification_history" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "qualification_history_evaluated_at_idx" ON "qualification_history" USING btree ("evaluated_at");