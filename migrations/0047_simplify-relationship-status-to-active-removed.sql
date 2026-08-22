-- Narrow relationship_status to ('active','removed'): the platform approval gate is gone, so
-- a link is either on or ended. Hand-ordered rather than left as drizzle-kit emitted it —
-- the generated form set an enum-typed DEFAULT while the column was still `text` and never
-- dropped the old default first, so the retype could fail on the existing
-- 'pending_approval'::relationship_status default. Drop default -> retype via text ->
-- recreate the type -> retype back -> restore default is the order that always works.
ALTER TABLE "org_relationships" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "org_relationships" ALTER COLUMN "status" SET DATA TYPE text USING "status"::text;--> statement-breakpoint
DROP TYPE "public"."relationship_status";--> statement-breakpoint
CREATE TYPE "public"."relationship_status" AS ENUM('active', 'removed');--> statement-breakpoint
ALTER TABLE "org_relationships" ALTER COLUMN "status" SET DATA TYPE "public"."relationship_status" USING "status"::"public"."relationship_status";--> statement-breakpoint
ALTER TABLE "org_relationships" ALTER COLUMN "status" SET DEFAULT 'active'::"public"."relationship_status";
