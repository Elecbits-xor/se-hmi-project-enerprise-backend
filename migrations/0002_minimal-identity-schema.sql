ALTER TABLE "membership_permission_overrides" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "module_actions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "modules" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "role_permissions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "org_relationships" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "relationship_invite_links" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "membership_permission_overrides" CASCADE;--> statement-breakpoint
DROP TABLE "module_actions" CASCADE;--> statement-breakpoint
DROP TABLE "modules" CASCADE;--> statement-breakpoint
DROP TABLE "role_permissions" CASCADE;--> statement-breakpoint
DROP TABLE "audit_log" CASCADE;--> statement-breakpoint
DROP TABLE "org_relationships" CASCADE;--> statement-breakpoint
DROP TABLE "relationship_invite_links" CASCADE;--> statement-breakpoint
ALTER TABLE "memberships" DROP CONSTRAINT "memberships_user_org_portal_uq";--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "role" SET DEFAULT 'member'::text;--> statement-breakpoint
DROP TYPE "public"."role_type";--> statement-breakpoint
CREATE TYPE "public"."role_type" AS ENUM('member', 'admin', 'owner');--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "role" SET DEFAULT 'member'::"public"."role_type";--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "role" SET DATA TYPE "public"."role_type" USING "role"::"public"."role_type";--> statement-breakpoint
DROP INDEX "idx_memberships_org_portal";--> statement-breakpoint
CREATE INDEX "idx_memberships_org" ON "memberships" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "memberships" DROP COLUMN "portal";--> statement-breakpoint
ALTER TABLE "memberships" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN "is_platform_owner";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN "is_customer_capable";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN "is_vendor_capable";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "must_reset_password";--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_org_uq" UNIQUE("user_id","org_id");--> statement-breakpoint
DROP TYPE "public"."membership_status";--> statement-breakpoint
DROP TYPE "public"."override_effect";--> statement-breakpoint
DROP TYPE "public"."portal_type";--> statement-breakpoint
DROP TYPE "public"."relationship_status";