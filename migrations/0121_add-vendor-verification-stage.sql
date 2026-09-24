CREATE TYPE "public"."vendor_verification_stage" AS ENUM('not_submitted', 'submitted', 'verified', 'rejected');--> statement-breakpoint
ALTER TABLE "vendor_profiles" ADD COLUMN "verification_stage" "vendor_verification_stage" DEFAULT 'not_submitted' NOT NULL;--> statement-breakpoint
ALTER TABLE "vendor_profiles" ADD COLUMN "platform_remark" text;--> statement-breakpoint
CREATE INDEX "idx_vendor_profiles_verification_stage" ON "vendor_profiles" USING btree ("verification_stage");