DROP INDEX "idx_submissions_org_kind";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "kind";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "category";--> statement-breakpoint
DROP TYPE "public"."submission_kind";