CREATE TABLE "pending_referrals" (
	"key" text PRIMARY KEY NOT NULL,
	"referral_token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "pending_referrals_expires_at_idx" ON "pending_referrals" USING btree ("expires_at");