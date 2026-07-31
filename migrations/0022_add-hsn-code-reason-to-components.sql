CREATE TYPE "public"."hsn_code_reason" AS ENUM('matched', 'default_no_match', 'default_error');--> statement-breakpoint
ALTER TABLE "components" ADD COLUMN "hsn_code_reason" "hsn_code_reason";