CREATE TYPE "public"."org_invite_status" AS ENUM('pending', 'org_selected', 'accepted', 'rejected', 'revoked');--> statement-breakpoint
ALTER TABLE "org_invites" RENAME COLUMN "accepted_org_id" TO "selected_org_id";--> statement-breakpoint
ALTER TABLE "org_invites" DROP CONSTRAINT "org_invites_accepted_org_id_organizations_id_fk";
--> statement-breakpoint
-- Hand-added (drizzle-kit can't express this): the partial unique index's predicate
-- `status = 'pending'` was stored typed as the OLD `invitation_status`. Retyping the column to
-- `org_invite_status` while that index exists fails with `operator does not exist:
-- org_invite_status = invitation_status`. Drop it before the type change, recreate it after —
-- its definition text is unchanged, so drizzle sees no diff and emits nothing on its own.
DROP INDEX "org_invites_inviter_email_role_pending_uq";--> statement-breakpoint
ALTER TABLE "org_invites" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "org_invites" ALTER COLUMN "status" SET DATA TYPE "public"."org_invite_status" USING "status"::text::"public"."org_invite_status";--> statement-breakpoint
ALTER TABLE "org_invites" ALTER COLUMN "status" SET DEFAULT 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "org_invites_inviter_email_role_pending_uq" ON "org_invites" USING btree ("inviter_org_id","email","invitee_role") WHERE status = 'pending';--> statement-breakpoint
ALTER TABLE "org_invites" ADD COLUMN "accepted_by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "org_invites" ADD COLUMN "org_relationship_id" uuid;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_selected_org_id_organizations_id_fk" FOREIGN KEY ("selected_org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_accepted_by_membership_id_memberships_id_fk" FOREIGN KEY ("accepted_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_org_relationship_id_org_relationships_id_fk" FOREIGN KEY ("org_relationship_id") REFERENCES "public"."org_relationships"("id") ON DELETE set null ON UPDATE no action;
