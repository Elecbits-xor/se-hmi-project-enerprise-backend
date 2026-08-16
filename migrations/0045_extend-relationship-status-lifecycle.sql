ALTER TYPE "public"."relationship_status" ADD VALUE 'pending_approval' BEFORE 'active';--> statement-breakpoint
ALTER TYPE "public"."relationship_status" ADD VALUE 'rejected' BEFORE 'removed';--> statement-breakpoint
ALTER TABLE "org_relationships" ALTER COLUMN "status" SET DEFAULT 'pending';