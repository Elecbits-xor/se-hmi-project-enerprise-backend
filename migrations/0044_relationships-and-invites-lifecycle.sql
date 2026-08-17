CREATE TYPE "public"."org_invite_role" AS ENUM('customer', 'vendor');--> statement-breakpoint
ALTER TYPE "public"."relationship_status" ADD VALUE 'pending_approval' BEFORE 'active';--> statement-breakpoint
ALTER TYPE "public"."relationship_status" ADD VALUE 'rejected' BEFORE 'removed';--> statement-breakpoint
CREATE TABLE "org_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inviter_org_id" uuid NOT NULL,
	"invitee_role" "org_invite_role" NOT NULL,
	"email" text NOT NULL,
	"services" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_hash" text NOT NULL,
	"status" "invitation_status" DEFAULT 'pending' NOT NULL,
	"invited_by_membership_id" uuid,
	"accepted_org_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_invites_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
DROP INDEX "invitations_org_email_pending_uq";--> statement-breakpoint
ALTER TABLE "org_relationships" ALTER COLUMN "status" SET DEFAULT 'pending';--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "portal_type" "portal_type" DEFAULT 'customer' NOT NULL;--> statement-breakpoint
ALTER TABLE "org_relationships" ADD COLUMN "services" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_inviter_org_id_organizations_id_fk" FOREIGN KEY ("inviter_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_invited_by_membership_id_memberships_id_fk" FOREIGN KEY ("invited_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_accepted_org_id_organizations_id_fk" FOREIGN KEY ("accepted_org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_org_invites_inviter" ON "org_invites" USING btree ("inviter_org_id");--> statement-breakpoint
CREATE INDEX "idx_org_invites_email" ON "org_invites" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "org_invites_inviter_email_role_pending_uq" ON "org_invites" USING btree ("inviter_org_id","email","invitee_role") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_org_email_portal_pending_uq" ON "invitations" USING btree ("org_id","email","portal_type") WHERE status = 'pending';