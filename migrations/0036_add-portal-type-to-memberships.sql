CREATE TYPE "public"."portal_type" AS ENUM('customer', 'vendor', 'platform');--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT "memberships_user_org_uq";--> statement-breakpoint
DROP INDEX "idx_memberships_org";--> statement-breakpoint
-- Custom (hand-written): drizzle-kit generates this column as `ADD COLUMN
-- "portal_type" "portal_type" NOT NULL`, which aborts on any database that already
-- has memberships — the rows predate portals, so the new column is null for all of
-- them and there is no schema default to fall back on (deliberately: a guessed
-- portal is the wrong face). Split into add-nullable, backfill, then enforce, so the
-- end state still matches the drizzle snapshot exactly.
--
-- Every existing membership is backfilled to 'customer'. The customer tree is the
-- only one with a mounted surface, so it is the only face any of these rows could
-- have been used through, and the old schema recorded no portal to recover instead.
ALTER TABLE "memberships" ADD COLUMN "portal_type" "portal_type";--> statement-breakpoint
UPDATE "memberships" SET "portal_type" = 'customer' WHERE "portal_type" IS NULL;--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "portal_type" SET NOT NULL;--> statement-breakpoint
-- Safe in either order relative to the backfill: collapsing every row onto one
-- portal keeps (user_id, org_id, portal_type) unique wherever (user_id, org_id) was.
CREATE INDEX "idx_memberships_org_portal" ON "memberships" USING btree ("org_id","portal_type");--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_org_portal_uq" UNIQUE("user_id","org_id","portal_type");
